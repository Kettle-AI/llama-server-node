import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { LlamaServer } from '../src/index.js'

const binary = [process.execPath, fileURLToPath(new URL('./fake-llama-server.js', import.meta.url))]
let dir
const model = (name) => path.join(dir, name)

before(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'llama-server-node-'))
  for (const name of ['tiny.gguf', 'mystery.gguf', 'slow.gguf']) await writeFile(model(name), 'GGUF')
})

after(() => rm(dir, { recursive: true, force: true }))

test('loads a model, reporting progress, then streams replies', async (t) => {
  const server = new LlamaServer({ binary, model: model('tiny.gguf') })
  t.after(() => server.stop())
  const progress = []
  server.on('progress', (p) => progress.push(p))
  await server.start()

  assert.equal(server.state, 'ready')
  assert.match(server.url, /^http:\/\/127\.0\.0\.1:\d+$/)
  assert.ok(progress.length > 5, `only ${progress.length} progress updates`)
  assert.ok(progress.every((p, i) => i === 0 || p > progress[i - 1]))
  assert.equal(progress.at(-1), 1)

  let thinking = ''
  let text = ''
  let done
  const reply = server.stream([{ role: 'user', content: 'hello there' }], {
    onReasoning: (t) => (thinking += t),
    onDone: (d) => (done = d)
  })
  for await (const piece of reply) text += piece
  assert.equal(text, 'You said: hello there')
  assert.equal(thinking, 'The user wrote to me.')
  assert.equal(done.finishReason, 'stop')
  assert.equal(done.timings.tokens, 4)

  const whole = await server.chat([{ role: 'user', content: 'again' }])
  assert.deepEqual(
    { text: whole.text, reasoning: whole.reasoning, finishReason: whole.finishReason },
    { text: 'You said: again', reasoning: 'The user wrote to me.', finishReason: 'stop' }
  )
  assert.equal(whole.timings.tokensPerSecond, 30)
  assert.deepEqual(await server.tokenize('one two three'), [1, 2, 3])
  assert.equal(await server.start(), undefined)

  let exit
  server.on('exit', (e) => (exit = e))
  await server.stop()
  assert.equal(server.state, 'stopped')
  assert.equal(server.url, '')
  assert.ok(exit)
})

test('keeps the key off the command line, and turns away requests without it', async (t) => {
  const server = new LlamaServer({ binary, model: model('tiny.gguf') })
  t.after(() => server.stop())
  await server.start()
  assert.ok(server.log.some((l) => l.includes('--port')))
  assert.ok(!server.log.some((l) => l.includes(server.apiKey)))
  const res = await fetch(`${server.url}/tokenize`, { method: 'POST', body: '{"content":"hi"}' })
  assert.equal(res.status, 401)
  await res.body?.cancel()
})

test('stops a reply part way, and the server carries on', async (t) => {
  const server = new LlamaServer({ binary, model: model('tiny.gguf') })
  t.after(() => server.stop())
  await server.start()

  const controller = new AbortController()
  let pieces = 0
  await assert.rejects(async () => {
    for await (const _ of server.stream([{ role: 'user', content: 'long' }], { signal: controller.signal })) {
      if (++pieces === 3) controller.abort()
    }
  }, { name: 'AbortError' })
  assert.equal(pieces, 3)

  for await (const _ of server.stream([{ role: 'user', content: 'long' }])) break
  assert.equal((await server.chat([{ role: 'user', content: 'still here' }])).text, 'You said: still here')
  await assert.rejects(server.chat([{ role: 'user', content: 'fail' }]), /answered 400: the request exceeds the available context size/)
})

test('explains why a model failed to load', async () => {
  const server = new LlamaServer({ binary, model: model('mystery.gguf') })
  const error = await server.start().then(
    () => assert.fail('it started'),
    (e) => e
  )
  assert.equal(error.name, 'LlamaServerError')
  assert.match(error.message, /doesn't support the mystery architecture/)
  assert.equal(error.exitCode, 1)
  assert.ok(error.log.some((l) => l.includes('exiting due to model loading error')))
  assert.equal(server.state, 'stopped')
})

test('gives up when the model takes too long, and can be stopped while loading', async () => {
  const slow = new LlamaServer({ binary, model: model('slow.gguf'), startTimeoutMs: 600 })
  await assert.rejects(slow.start(), /didn't finish loading within 1 second\n/)
  assert.equal(slow.state, 'stopped')

  const stopped = new LlamaServer({ binary, model: model('slow.gguf') })
  const starting = stopped.start()
  await new Promise((resolve) => stopped.once('log', resolve))
  await stopped.stop()
  await assert.rejects(starting, /stopped before the model finished loading/)
  assert.equal(stopped.state, 'stopped')
})

test('says what is missing', async () => {
  await assert.rejects(
    new LlamaServer({ binary: path.join(dir, 'no-llama-server'), model: model('tiny.gguf') }).start(),
    /Can't find llama-server at/
  )
  await assert.rejects(new LlamaServer({ binary, model: model('nowhere.gguf') }).start(), /Can't find the model at/)
  assert.throws(() => new LlamaServer({ binary }), /needs the path to a \.gguf model/)
  await assert.rejects(new LlamaServer({ binary, model: model('tiny.gguf') }).chat([]), /isn't running/)
})
