<p align="center">
  <img src="assets/kettle.svg" width="72" height="72" alt="Kettle">
</p>

<h1 align="center">llama-server-node</h1>

<p align="center">
  Run llama.cpp's llama-server from Node.js.<br>
  Start it on a free port, watch the model load, stream replies and stop it cleanly.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/node-%E2%89%A5%2022-11F691?style=flat-square&labelColor=141415" alt="Node 22 or newer">
  <img src="https://img.shields.io/badge/dependencies-none-11F691?style=flat-square&labelColor=141415" alt="No dependencies">
  <img src="https://img.shields.io/badge/types-included-11F691?style=flat-square&labelColor=141415" alt="TypeScript types included">
  <img src="https://img.shields.io/badge/license-MIT-11F691?style=flat-square&labelColor=141415" alt="MIT licence">
</p>

<p align="center">
  <a href="#usage">Usage</a> · <a href="#api">API</a> · <a href="#how-it-works">How it works</a> · <a href="#whats-in-the-repo">What's in the repo</a>
</p>

<br>

## What it is

llama-server is the HTTP server that comes with [llama.cpp](https://github.com/ggml-org/llama.cpp). It loads a GGUF model and answers on an OpenAI-compatible API. Running it from an app means handling everything around it: finding a free port, showing progress while the model loads, knowing when it's ready, reading a reply as it streams in, explaining why it didn't start, and not leaving it running after your app quits.

llama-server-node does all of that in one class, in about 370 lines with no dependencies. It comes from [Kettle](https://github.com/Kettle-AI), which runs llama-server the same way each time you pick a model.

- **Private by default.** Listens on 127.0.0.1 with a random key of its own. The key goes to llama-server in its environment, not on the command line, so it doesn't show up in the process list.
- **Loading progress.** A `progress` event from 0 to 1, read from the dots llama.cpp prints as it loads each 1% of the model.
- **Knows when it's ready.** Waits for `/health` to stop answering 503, with a time limit, and notices straight away if the process exits instead.
- **Streaming.** Replies come as an async iterator of text. A thinking model's reasoning comes separately, and the reply's speed comes at the end.
- **Cancel any time.** Pass an `AbortSignal`, or just `break` out of the loop.
- **Errors that say why.** A missing binary or model, an architecture the build doesn't know, running out of memory or a port in use each get a plain reason, with the last lines of llama-server's log attached.
- **Cleans up.** `stop()` asks llama-server to quit and forces it after 5 seconds. If your process exits first, llama-server goes with it.

## Usage

Needs Node.js 22 or newer, and llama-server from a [llama.cpp release](https://github.com/ggml-org/llama.cpp/releases) or your own build. Copy `src` into your project, or add it from GitHub:

```sh
npm install github:Kettle-AI/llama-server-node
```

```js
import { LlamaServer } from 'llama-server-node'

const server = new LlamaServer({
  binary: 'C:/llama.cpp/llama-server.exe',
  model: 'C:/models/gemma-4-12b-it-Q6_K.gguf',
  contextSize: 8192,
  args: ['--jinja']
})

server.on('progress', (p) => console.log(`Loading ${Math.round(p * 100)}%`))
await server.start()

for await (const text of server.stream([{ role: 'user', content: 'What is a GGUF file?' }])) {
  process.stdout.write(text)
}

await server.stop()
```

### A whole reply at once

```js
const reply = await server.chat([
  { role: 'system', content: 'Answer in one sentence.' },
  { role: 'user', content: 'Why is the sky blue?' }
])

reply.text                    // the answer
reply.reasoning               // the thinking, for models that think first
reply.finishReason            // 'stop', or 'length' if it ran out of room
reply.timings.tokensPerSecond // how fast it wrote
```

### Thinking models

llama-server sends a thinking model's reasoning in a field of its own when it's using the model's chat template (`--jinja`). `stream()` keeps it out of the answer and hands it to `onReasoning`:

```js
const reply = server.stream(messages, {
  onReasoning: (text) => thinking.append(text),
  onDone: ({ timings }) => console.log(`${timings.tokensPerSecond.toFixed(1)} tokens a second`)
})

for await (const text of reply) answer.append(text)
```

### Stop a reply part way

```js
const controller = new AbortController()
stopButton.onclick = () => controller.abort()

for await (const text of server.stream(messages, { signal: controller.signal })) answer.append(text)
```

Leaving the loop with `break` ends the request too, and llama-server stops writing. The server itself keeps running for the next reply.

### Sampling and other request options

Anything in `params` goes in the request body, so every option llama-server takes works:

```js
await server.chat(messages, { params: { temperature: 0.6, top_p: 0.95, max_tokens: 400 } })
```

### Endpoints this class doesn't wrap

`request()` is `fetch` with the server's address and key filled in:

```js
const props = await (await server.request('/props')).json() // context size, chat template, build and more
const tokens = await server.tokenize('How many tokens is this?')
```

### When it doesn't start

```js
try {
  await server.start()
} catch (error) {
  error.message  // "The model didn't fit in memory. Try fewer GPU layers or a smaller context size. (exit 1)"
                 //  followed by the last lines of the log
  error.log      // the last lines llama-server printed
  error.exitCode // 1
}
```

## API

### `new LlamaServer(options)`

| Option | Default | What it does |
| --- | --- | --- |
| `binary` | Required | Path to llama-server (`llama-server.exe` on Windows), or `[command, ...args]` to start it through something else |
| `model` | Required | Path to the `.gguf` model. For a model split into parts, the first part |
| `contextSize` | `4096` | Tokens a chat can hold (`--ctx-size`) |
| `gpuLayers` | llama-server's own | Layers to put on the graphics card (`--n-gpu-layers`) |
| `threads` | llama-server's own | Processor threads (`--threads`) |
| `host` | `127.0.0.1` | Only this computer can connect. `0.0.0.0` opens it to your network |
| `port` | A free one | |
| `apiKey` | Random | The key every request needs |
| `args` | `[]` | Any other llama-server flags, like `['--jinja']` |
| `startTimeoutMs` | `300000` | How long to wait for the model to load |

### Methods

| Method | Returns | What it does |
| --- | --- | --- |
| `start()` | `Promise<void>` | Starts llama-server and resolves once the model has loaded. Safe to call again while it's starting or running |
| `stream(messages, options?)` | `AsyncGenerator<string>` | The answer, piece by piece as it's written. Options: `signal`, `params`, `onReasoning`, `onDone` |
| `chat(messages, options?)` | `Promise<Reply>` | `{ text, reasoning, finishReason, timings }` once the reply ends. Options: `signal`, `params` |
| `tokenize(text)` | `Promise<number[]>` | Token ids from the model's own tokenizer |
| `request(path, init?)` | `Promise<Response>` | A `fetch` to any endpoint, with the key |
| `stop()` | `Promise<void>` | Asks llama-server to quit, forces it after 5 seconds, and resolves once it has gone |

### Properties

| Property | What it is |
| --- | --- |
| `state` | `'stopped'`, `'starting'` or `'ready'` |
| `url` | Where it's listening, like `http://127.0.0.1:52817`. Empty when it isn't ready |
| `log` | The last 80 lines llama-server printed |
| `apiKey` | The key requests need, if you call it from somewhere else |

### Events

| Event | Gets | When |
| --- | --- | --- |
| `progress` | `number` | While the model loads, from 0 up to 0.99. Then 1 once it's ready |
| `log` | `string` | Each line llama-server prints |
| `exit` | `{ code, signal }` | llama-server has stopped, whether you stopped it or it crashed |

### Also exported

| Export | What it is |
| --- | --- |
| `LlamaServerError` | The error `start()` and requests throw, with `log` and `exitCode` |
| `SseParser`, `readEvents()` | The server-sent events parser, which works with any OpenAI-style stream |
| `freePort(host?)` | Asks the operating system for a port nothing is using |

## How it works

```mermaid
sequenceDiagram
    participant App as Your code
    participant Lib as LlamaServer
    participant LS as llama-server
    App->>Lib: start()
    Lib->>Lib: Pick a free port and a random key
    Lib->>LS: Spawn with --model and --port, key in LLAMA_API_KEY
    loop Until the model has loaded
        LS-->>Lib: A dot for each 1% loaded
        Lib-->>App: progress event
        Lib->>LS: GET /health every 250 ms
        LS-->>Lib: 503 Loading model
    end
    LS-->>Lib: 200 ok
    Lib-->>App: start() resolves
    App->>Lib: stream(messages)
    Lib->>LS: POST /v1/chat/completions, streaming
    LS-->>Lib: Server-sent events
    Lib-->>App: The answer, piece by piece
    App->>Lib: stop()
    Lib->>LS: Quit, forced after 5 seconds
```

1. **Start.** `start()` checks the model is there, asks the operating system for a free port (`src/port.js`), makes a random key and spawns llama-server with the key in its environment. On Windows, `windowsHide` keeps a console window from opening.
2. **Progress.** llama.cpp prints a dot for each 1% of the model it loads, on a line of their own. Both of llama-server's output streams are read as they arrive, and a line of dots is turned into progress before it's finished, so the bar moves smoothly. Every other line goes to the `log` event, and the last 80 are kept.
3. **Ready.** llama-server answers `/health` with 503 until the model has loaded. It's asked every 250 ms, in a race with the process exiting and the time limit. If the process exits first, its log is checked against the failures llama.cpp is known for, to say why.
4. **Replies.** `stream()` posts to `/v1/chat/completions` with `stream: true` and reads the server-sent events as they come (`src/sse.js`). The parser copes with text cut anywhere, even between the `\r` and `\n` of a line ending or in the middle of a character. Answer text is yielded, reasoning goes to `onReasoning`, and the timings in the last event go to `onDone`.
5. **Stop.** `stop()` asks llama-server to quit, and kills it if it's still there after 5 seconds. An exit hook does the same if your process ends without calling `stop()`.

## What's in the repo

| File | What it does |
| --- | --- |
| `src/server.js` | The `LlamaServer` class: starting, progress, health checks, errors, replies and stopping |
| `src/sse.js` | `SseParser` and `readEvents()`: server-sent events from text cut anywhere |
| `src/port.js` | `freePort()` |
| `src/index.js` | What the package exports |
| `index.d.ts` | TypeScript types, events included |
| `examples/chat.js` | Loads a model, streams one answer with its speed, and shuts down |
| `tests/fake-llama-server.js` | A stand-in for llama-server that speaks its API, so the tests need no model |
| `tests/server.test.js` | Starting, progress, streaming, cancelling, the key, time limits and load errors |
| `tests/sse.test.js` | The parser, fed the same stream cut every 1 to 13 characters |

## Development

```sh
npm test
```

The tests run against `tests/fake-llama-server.js`, a small Node server that takes llama-server's flags, prints the same kind of log (dots included), answers `/health` with 503 while it loads, checks the key and streams replies the way llama-server does. They take about 2 seconds and don't need llama.cpp or a model.

To try a real model:

```sh
node examples/chat.js "C:\llama.cpp\llama-server.exe" "C:\models\gemma-4-12b-it-Q6_K.gguf" "What is a GGUF file?"
```

## Related

[gguf-peek](https://github.com/Kettle-AI/gguf-peek) reads a model's header without loading it: its context length, layers and quantization, which help pick `contextSize` and `gpuLayers` before you start it.

## Licence

MIT. Made for [Kettle](https://github.com/Kettle-AI), local AI made easy.
