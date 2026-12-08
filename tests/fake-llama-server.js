// A stand-in for llama-server in the tests. It takes the same flags and answers the endpoints the library uses,
// the way llama-server does: /health is 503 while the model loads, and the key comes from LLAMA_API_KEY.
import http from 'node:http'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

const flag = (name, fallback) => {
  const i = process.argv.indexOf(name)
  return i === -1 ? fallback : process.argv[i + 1]
}
const model = path.basename(flag('--model', ''))
const host = flag('--host', '127.0.0.1')
const port = Number(flag('--port', '8080'))
const key = process.env.LLAMA_API_KEY
const say = (line) => process.stderr.write(`${line}\n`)

say('build: 0 (fake llama-server for tests)')
say(`system_info: args = ${process.argv.slice(2).join(' ')}`)
say(`llama_model_loader: loaded meta data from ${model} (version GGUF V3 (latest))`)

if (model.startsWith('mystery')) {
  say("llama_model_load: error loading model: error loading model architecture: unknown model architecture: 'mystery'")
  say('main: exiting due to model loading error')
  process.exit(1)
}

let ready = false

const json = (res, status, body) => {
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(body))
}

const readBody = async (req) => {
  let text = ''
  for await (const chunk of req) text += chunk
  return JSON.parse(text || '{}')
}

const chunk = (delta, extra = {}) => ({
  object: 'chat.completion.chunk',
  model,
  choices: [{ index: 0, delta, finish_reason: null }],
  ...extra
})

const server = http.createServer(async (req, res) => {
  if (req.url === '/health') {
    return ready
      ? json(res, 200, { status: 'ok' })
      : json(res, 503, { error: { code: 503, message: 'Loading model', type: 'unavailable_error' } })
  }
  if (req.headers.authorization !== `Bearer ${key}`) {
    return json(res, 401, { error: { code: 401, message: 'Invalid API Key', type: 'authentication_error' } })
  }
  if (req.url === '/tokenize') {
    const { content } = await readBody(req)
    return json(res, 200, { tokens: content.split(' ').map((_, i) => i + 1) })
  }
  if (req.url === '/v1/chat/completions') {
    const body = await readBody(req)
    const asked = body.messages.at(-1).content
    if (asked === 'fail') return json(res, 400, { error: { code: 400, message: 'the request exceeds the available context size', type: 'exceed_context_size_error' } })
    const words = asked === 'long' ? Array.from({ length: 200 }, (_, i) => `word${i} `) : ['You ', 'said: ', ...asked.split(/(?<= )/)]
    let closed = false
    res.on('close', () => (closed = true))
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    const send = (data) => res.write(`data: ${JSON.stringify(data)}\n\n`)
    send(chunk({ role: 'assistant', content: null }))
    for (const t of ['The user ', 'wrote to me.']) send(chunk({ reasoning_content: t }))
    for (const w of words) {
      if (closed) return
      send(chunk({ content: w }))
      await sleep(asked === 'long' ? 15 : 1)
    }
    const timings = { prompt_n: 12, prompt_ms: 30, predicted_n: words.length, predicted_ms: 100, predicted_per_second: words.length * 10 }
    send({ ...chunk({}), choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], timings })
    res.end('data: [DONE]\n\n')
    return
  }
  json(res, 404, { error: { code: 404, message: 'File Not Found', type: 'not_found_error' } })
})

server.listen(port, host, async () => {
  say(`main: HTTP server is listening, hostname: ${host}, port: ${port}`)
  say('main: loading model')
  if (model.startsWith('slow')) return
  for (let i = 0; i < 100; i++) {
    process.stderr.write('.')
    if (i % 10 === 9) await sleep(10)
  }
  process.stderr.write('\n')
  say('main: model loaded')
  ready = true
})
