import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { access } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'
import { freePort } from './port.js'
import { readEvents } from './sse.js'

const KEEP_LINES = 80

export class LlamaServerError extends Error {
  /** @param {string} message @param {string[]} [log] @param {number | null} [exitCode] */
  constructor(message, log = [], exitCode = null) {
    super(message)
    this.name = 'LlamaServerError'
    this.log = log
    this.exitCode = exitCode
  }
}

const HINTS = [
  [/unknown model architecture: '([^']+)'/, (m) => `This llama-server build doesn't support the ${m[1]} architecture. A newer llama.cpp release may.`],
  [/out of memory|failed to allocate|cudaMalloc failed|ErrorOutOfDeviceMemory/i, () => `The model didn't fit in memory. Try fewer GPU layers or a smaller context size.`],
  [/couldn't bind|address already in use/i, () => `The port is already in use.`],
  [/failed to load model|error loading model/i, () => `llama-server couldn't load the model. The file may be incomplete or damaged.`]
]

function failure(text, log, exitCode = null) {
  const tail = log.slice(-8)
  return new LlamaServerError(tail.length ? `${text}\n\n  ${tail.join('\n  ')}` : text, [...log], exitCode)
}

const urlHost = (host) => {
  const local = host === '0.0.0.0' ? '127.0.0.1' : host === '::' ? '::1' : host
  return local.includes(':') ? `[${local}]` : local
}

async function healthy(url) {
  try {
    const res = await fetch(`${url}/health`, { signal: AbortSignal.timeout(2000) })
    await res.body?.cancel()
    return res.ok
  } catch {
    return false
  }
}

async function httpError(res) {
  const text = await res.text().catch(() => '')
  let message = text
  try {
    message = JSON.parse(text).error?.message ?? text
  } catch {}
  return new LlamaServerError(`llama-server answered ${res.status}${message ? `: ${message}` : ''}`)
}

const timingsOf = (t) => ({
  promptTokens: t.prompt_n,
  promptMs: t.prompt_ms,
  tokens: t.predicted_n,
  ms: t.predicted_ms,
  tokensPerSecond: t.predicted_per_second
})

/**
 * Runs llama.cpp's llama-server as a child process and talks to it over its OpenAI-compatible API.
 * Events: `progress` (0 to 1 while the model loads), `log` (each line it prints) and `exit` ({ code, signal }).
 */
export class LlamaServer extends EventEmitter {
  /** @type {import('node:child_process').ChildProcess | null} */
  #child = null
  /** @type {Promise<{ code?: number | null, signal?: string | null, error?: Error }> | null} */
  #gone = null
  /** @type {Promise<void> | null} */
  #starting = null
  #state = 'stopped'
  #stopping = false
  #url = ''
  #progress = 0
  /** @type {string[]} */
  #log = []

  /** @param {import('../index').LlamaServerOptions} options */
  constructor(options) {
    super()
    if (!options?.binary) throw new TypeError('LlamaServer needs the path to llama-server (options.binary)')
    if (!options.model) throw new TypeError('LlamaServer needs the path to a .gguf model (options.model)')
    this.options = { host: '127.0.0.1', contextSize: 4096, startTimeoutMs: 300_000, args: [], ...options }
    this.apiKey = options.apiKey ?? randomBytes(24).toString('base64url')
  }

  /** 'stopped', 'starting' or 'ready'. */
  get state() {
    return this.#state
  }

  /** Where the server listens, like http://127.0.0.1:52817. Empty until it's ready. */
  get url() {
    return this.#url
  }

  /** The last lines llama-server printed. */
  get log() {
    return [...this.#log]
  }

  /** Starts llama-server and resolves once the model has loaded. Safe to call again while it's starting or running. */
  start() {
    if (this.#state === 'ready') return Promise.resolve()
    this.#starting ??= this.#launch().finally(() => (this.#starting = null))
    return this.#starting
  }

  async #launch() {
    const o = this.options
    this.#stopping = false
    try {
      await access(o.model)
    } catch {
      throw new LlamaServerError(`Can't find the model at ${o.model}`)
    }
    const port = o.port ?? (await freePort(o.host))
    if (this.#stopping) throw new LlamaServerError('llama-server was stopped before the model finished loading')

    const [command, ...lead] = [o.binary].flat()
    const args = [...lead, '--model', o.model, '--host', o.host, '--port', String(port), '--ctx-size', String(o.contextSize)]
    if (o.gpuLayers !== undefined) args.push('--n-gpu-layers', String(o.gpuLayers))
    if (o.threads !== undefined) args.push('--threads', String(o.threads))
    args.push(...o.args)

    this.#log = []
    this.#progress = 0
    const child = spawn(command, args, {
      env: { ...process.env, LLAMA_API_KEY: this.apiKey },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    })
    this.#child = child
    this.#state = 'starting'
    this.#follow(child.stdout)
    this.#follow(child.stderr)

    const kill = () => child.kill()
    process.once('exit', kill)
    const gone = new Promise((resolve) => {
      child.once('error', (error) => resolve({ error }))
      child.once('exit', (code, signal) => resolve({ code, signal }))
    })
    this.#gone = gone
    gone.then(({ code = null, signal = null }) => {
      process.off('exit', kill)
      if (this.#child !== child) return
      this.#child = null
      this.#gone = null
      this.#state = 'stopped'
      this.#url = ''
      this.emit('exit', { code, signal })
    })

    const url = `http://${urlHost(o.host)}:${port}`
    const deadline = Date.now() + o.startTimeoutMs
    for (;;) {
      const ended = await Promise.race([gone, sleep(250).then(() => null)])
      if (ended) throw this.#startError(ended, command)
      if (await healthy(url)) break
      if (Date.now() > deadline) {
        await this.stop()
        const s = Math.max(1, Math.round(o.startTimeoutMs / 1000))
        throw failure(`llama-server didn't finish loading within ${s === 1 ? '1 second' : `${s} seconds`}`, this.#log)
      }
    }
    this.#url = url
    this.#state = 'ready'
    this.#report(1)
  }

  #startError({ error, code, signal }, command) {
    if (error?.code === 'ENOENT') return new LlamaServerError(`Can't find llama-server at ${command}`)
    if (error?.code === 'EACCES') return new LlamaServerError(`${command} isn't allowed to run. Check its permissions.`)
    if (error) return new LlamaServerError(`llama-server couldn't start: ${error.message}`)
    if (this.#stopping) return failure('llama-server was stopped before the model finished loading', this.#log, code)
    const text = this.#log.join('\n')
    const hint = HINTS.map(([pattern, say]) => [text.match(pattern), say]).find(([m]) => m)
    const why = hint ? hint[1](hint[0]) : 'llama-server stopped before the model loaded.'
    return failure(`${why} (exit ${code ?? signal})`, this.#log, code)
  }

  #follow(stream) {
    let line = ''
    stream.setEncoding('utf8')
    stream.on('data', (text) => {
      const lines = (line + text).split(/\r?\n/)
      line = lines.pop() ?? ''
      for (const l of lines) this.#line(l)
      if (/^\.+$/.test(line)) this.#report(Math.min(line.length / 100, 0.99))
    })
    stream.on('end', () => line && this.#line(line))
  }

  // llama.cpp prints a dot for each 1% of the model it loads, on a line of their own.
  #line(line) {
    if (/^\.+$/.test(line)) return this.#report(0.99)
    this.#log.push(line)
    if (this.#log.length > KEEP_LINES) this.#log.shift()
    this.emit('log', line)
  }

  #report(progress) {
    if (progress <= this.#progress) return
    this.#progress = progress
    this.emit('progress', progress)
  }

  /** Stops llama-server: asks it to quit, and forces it after 5 seconds. */
  async stop() {
    this.#stopping = true
    const child = this.#child
    const gone = this.#gone
    if (!child || !gone) return
    child.kill()
    const force = setTimeout(() => child.kill('SIGKILL'), 5000)
    await gone
    clearTimeout(force)
  }

  /** Sends a request to llama-server with its key. For endpoints this class doesn't wrap, like /props or /slots. */
  async request(path, init = {}) {
    if (this.#state !== 'ready') throw new LlamaServerError("llama-server isn't running. Call start() first.")
    const headers = new Headers(init.headers)
    headers.set('Authorization', `Bearer ${this.apiKey}`)
    return fetch(this.#url + path, { ...init, headers })
  }

  async #post(path, body, signal) {
    const res = await this.request(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal
    })
    if (!res.ok) throw await httpError(res)
    return res
  }

  /**
   * Streams a reply, yielding the answer as it's written. Thinking goes to `onReasoning`.
   * @param {import('../index').Message[]} messages
   * @param {import('../index').StreamOptions} [options]
   */
  async *stream(messages, options = {}) {
    const res = await this.#post('/v1/chat/completions', { ...options.params, messages, stream: true }, options.signal)
    let finishReason = null
    let timings = null
    for await (const event of readEvents(/** @type {AsyncIterable<Uint8Array>} */ (res.body))) {
      if (event.error) throw new LlamaServerError(event.error.message ?? 'llama-server stopped the reply')
      if (event.timings) timings = timingsOf(event.timings)
      const choice = event.choices?.[0]
      if (choice?.finish_reason) finishReason = choice.finish_reason
      if (choice?.delta?.reasoning_content) options.onReasoning?.(choice.delta.reasoning_content)
      if (choice?.delta?.content) yield choice.delta.content
    }
    options.onDone?.({ finishReason, timings })
  }

  /**
   * Gets a whole reply at once.
   * @param {import('../index').Message[]} messages
   * @param {import('../index').ChatOptions} [options]
   * @returns {Promise<import('../index').Reply>}
   */
  async chat(messages, options = {}) {
    let text = ''
    let reasoning = ''
    let done = { finishReason: null, timings: null }
    const pieces = this.stream(messages, {
      ...options,
      onReasoning: (t) => (reasoning += t),
      onDone: (d) => (done = d)
    })
    for await (const piece of pieces) text += piece
    return { text, reasoning, ...done }
  }

  /** @param {string} text @returns {Promise<number[]>} */
  async tokenize(text) {
    const res = await this.#post('/tokenize', { content: text })
    return (await res.json()).tokens
  }
}
