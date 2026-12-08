import assert from 'node:assert/strict'
import { test } from 'node:test'
import { SseParser, readEvents } from '../src/index.js'

const stream = ': keep-alive\r\ndata: {"a":1}\r\n\r\ndata: line one\ndata: line two\n\nevent: note\nid: 7\ndata:no space\n\ndata: last'
const expected = ['{"a":1}', 'line one\nline two', 'no space', 'last']

test('splits events the same way however the text is cut up', () => {
  for (const size of [1, 2, 3, 5, 8, 13, stream.length]) {
    const parser = new SseParser()
    const events = []
    for (let i = 0; i < stream.length; i += size) events.push(...parser.push(stream.slice(i, i + size)))
    events.push(...parser.end())
    assert.deepEqual(events, expected, `cut every ${size} characters`)
  }
})

test('reads JSON events from a byte stream, up to [DONE]', async () => {
  const bytes = new TextEncoder().encode('data: {"text":"café ☕"}\n\ndata: {"text":"two"}\n\ndata: [DONE]\n\ndata: {"text":"after"}\n\n')
  const body = (async function* () {
    for (let i = 0; i < bytes.length; i += 3) yield bytes.subarray(i, i + 3)
  })()
  const events = []
  for await (const event of readEvents(body)) events.push(event.text)
  assert.deepEqual(events, ['café ☕', 'two'])
})
