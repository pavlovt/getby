/** Readers for the answers that come in parts: event streams and lines of JSON. */

import { failureOf } from './body.js'
import { sourceOf } from './network.js'

/** One event of an event stream. */
export interface ServerEvent {
  /** Its name. `message` when the server names none. */
  event: string
  /** The lines of its `data`, joined with a newline. Text: it is not parsed. */
  data: string
  /** The last id the server sent, also with an earlier event. */
  id?: string
  /** The last wait before a new connection that the server asked for, in milliseconds. */
  retry?: number
}

/** What the server said that is not in an event: it stays for the next connection. */
export interface Said {
  id?: string
  retry?: number
}

type Source = Response | ReadableStream<Uint8Array>

/** The lines of a body, without their ends: `\n`, `\r\n` or `\r`. Leaving closes the connection. */
async function* linesOf(from: Source): AsyncGenerator<string> {
  const stream = from instanceof Response ? from.body : from
  if (!stream) return
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  let rest = ''
  try {
    for (;;) {
      let part: ReadableStreamReadResult<Uint8Array>
      try {
        part = await reader.read()
      } catch (error) {
        const source = sourceOf(stream)
        throw source ? failureOf(error, source.request, source.response) : error
      }
      rest += part.done ? decoder.decode() : decoder.decode(part.value, { stream: true })
      // A `\r` at the end of a part may be the first half of `\r\n`.
      const held = !part.done && rest.endsWith('\r') ? '\r' : ''
      const lines = (held ? rest.slice(0, -1) : rest).split(/\r\n|\r|\n/)
      rest = lines.pop()! + held
      yield* lines
      if (part.done) break
    }
    if (rest) yield rest
  } finally {
    // Nothing to do at the end of the body. Before it, this is what closes the connection.
    reader.cancel().catch(() => {})
  }
}

/** The events of a stream, and in `said` its ids and waits, also those that came with no data. */
export async function* eventsOf(from: Source, said: Said): AsyncGenerator<ServerEvent> {
  let event = ''
  let data: string[] = []
  for await (const line of linesOf(from)) {
    if (line === '') {
      if (data.length) {
        const next: ServerEvent = { event: event || 'message', data: data.join('\n') }
        if (said.id !== undefined) next.id = said.id
        if (said.retry !== undefined) next.retry = said.retry
        yield next
      }
      event = ''
      data = []
      continue
    }
    const colon = line.indexOf(':')
    // A comment, as a server sends to keep the connection.
    if (colon === 0) continue
    const field = colon < 0 ? line : line.slice(0, colon)
    const value = colon < 0 ? '' : line.slice(line[colon + 1] === ' ' ? colon + 2 : colon + 1)
    if (field === 'data') data.push(value)
    else if (field === 'event') event = value
    else if (field === 'id') {
      if (!value.includes('\0')) said.id = value
    } else if (field === 'retry' && /^\d+$/.test(value)) said.retry = Number(value)
  }
}

/**
 * The events of an event stream (`text/event-stream`), as they come:
 * `for await (const { data } of readEvents(await api.post('/chat', body)))`. It takes a `Response`
 * or its body. Comments and events without `data` are skipped. Leaving the loop closes the
 * connection. An abort is thrown as it is; a connection that is lost on the way throws a
 * `ToriokiError` of kind `'network'`.
 */
export function readEvents(from: Response | ReadableStream<Uint8Array>): AsyncIterable<ServerEvent> {
  return eventsOf(from, {})
}

/**
 * The lines of a stream of JSON (`application/x-ndjson`), each parsed: `for await (const line of
 * readLines<Part>(response))`. Empty lines are skipped, and `parse` takes the place of `JSON.parse`.
 * It closes and throws as `readEvents` does.
 */
export async function* readLines<T = unknown>(
  from: Response | ReadableStream<Uint8Array>,
  parse: (line: string) => T = JSON.parse,
): AsyncGenerator<T> {
  for await (const line of linesOf(from)) {
    if (line.trim()) yield parse(line)
  }
}
