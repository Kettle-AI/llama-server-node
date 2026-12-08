// Loads a model, streams one reply and shuts down:
//   node examples/chat.js <llama-server> <model.gguf> "Your question"
import { LlamaServer } from '../src/index.js'

const [binary, model, question = 'What is a GGUF file? Two sentences.'] = process.argv.slice(2)
if (!binary || !model) {
  console.error('Usage: node examples/chat.js <llama-server> <model.gguf> [question]')
  process.exit(1)
}

const server = new LlamaServer({ binary, model, contextSize: 8192, args: ['--jinja'] })
server.on('progress', (p) => process.stdout.write(`\rLoading ${Math.round(p * 100)}%`))

try {
  await server.start()
  process.stdout.write('\n\n')
  let stats = null
  const reply = server.stream([{ role: 'user', content: question }], { onDone: ({ timings }) => (stats = timings) })
  for await (const text of reply) process.stdout.write(text)
  if (stats) console.log(`\n\n${stats.tokens} tokens at ${stats.tokensPerSecond.toFixed(1)} per second`)
} catch (error) {
  console.error(`\n${error.message}`)
  process.exitCode = 1
} finally {
  await server.stop()
}
