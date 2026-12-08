/**
 * Splits a server-sent event stream into events. Text can arrive cut anywhere, even between the \r and \n of a line
 * ending. Only `data:` fields are kept, which is all llama-server sends.
 */
export class SseParser {
  #rest = ''
  #data = []

  /** @param {string} text @returns {string[]} the data of each event this text completed */
  push(text) {
    const lines = (this.#rest + text).split(/\r\n|\n|\r(?!$)/)
    this.#rest = lines.pop() ?? ''
    const events = []
    for (const line of lines) this.#line(line, events)
    return events
  }

  /** Call once the stream ends, for an event the server didn't finish with a blank line. */
  end() {
    const events = []
    if (this.#rest) this.#line(this.#rest.replace(/\r$/, ''), events)
    this.#rest = ''
    this.#line('', events)
    return events
  }

  #line(line, events) {
    if (line === '') {
      if (this.#data.length) events.push(this.#data.join('\n'))
      this.#data = []
      return
    }
    if (line.startsWith(':')) return
    const colon = line.indexOf(':')
    const field = colon === -1 ? line : line.slice(0, colon)
    if (field !== 'data') return
    const value = colon === -1 ? '' : line.slice(colon + 1)
    this.#data.push(value.startsWith(' ') ? value.slice(1) : value)
  }
}

/**
 * Reads a response body of server-sent events and yields each event's data as JSON, up to `[DONE]`.
 * @param {AsyncIterable<Uint8Array>} body
 */
export async function* readEvents(body) {
  const parser = new SseParser()
  const decoder = new TextDecoder()
  const batches = async function* () {
    for await (const bytes of body) yield parser.push(decoder.decode(bytes, { stream: true }))
    yield [...parser.push(decoder.decode()), ...parser.end()]
  }
  for await (const batch of batches()) {
    for (const data of batch) {
      if (data === '[DONE]') return
      yield JSON.parse(data)
    }
  }
}
