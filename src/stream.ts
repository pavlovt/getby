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

/** What a reader holds, for who leaves it from the outside while it waits. */
interface Held {
  reader?: ReadableStreamDefaultReader<Uint8Array>
  /** It was left: what still comes is given to nobody. */
  left?: boolean
}

/** The lines of a body, without their ends: `\n`, `\r\n` or `\r`. Leaving closes the connection. */
async function* linesOf(from: Source, held: Held): AsyncGenerator<string> {
  const stream = from instanceof Response ? from.body : from
  if (!stream) return
  const reader = stream.getReader()
  held.reader = reader
  const decoder = new TextDecoder()
  /** The parts of a line that has not ended. Joined once, at its end: a long line comes in many. */
  let rest: string[] = []
  /** The part before ended with `\r`, which ended a line: a `\n` that comes first now is its other half. */
  let halved = false
  try {
    for (;;) {
      let part: ReadableStreamReadResult<Uint8Array>
      try {
        part = await reader.read()
      } catch (error) {
        const source = sourceOf(stream)
        throw source ? failureOf(error, source.request, source.response) : error
      }
      if (held.left) return
      let text = part.done ? decoder.decode() : decoder.decode(part.value, { stream: true })
      if (text) {
        if (halved && text[0] === '\n') text = text.slice(1)
        // Its line is given now, and not held until more bytes come: they may never.
        halved = text.endsWith('\r')
      }
      const lines = text.split(/\r\n|\r|\n/)
      const last = lines.pop()!
      if (lines.length > 0) {
        lines[0] = rest.join('') + lines[0]
        rest = []
      }
      if (last) rest.push(last)
      yield* lines
      if (part.done) break
    }
    if (rest.length > 0) yield rest.join('')
  } finally {
    // Nothing to do at the end of the body. Before it, this is what closes the connection.
    reader.cancel().catch(() => {})
  }
}

/**
 * A reader that closes the connection whenever it is left. A generator that has not started runs
 * nothing when it is returned, so its `finally` would never cancel the body. And one that waits for
 * a part is returned only when that comes, which may be never.
 */
function closing<T, G extends AsyncGenerator<T>>(from: Source, held: Held, parts: G): G {
  let started = false
  const next = parts.next.bind(parts)
  const back = parts.return.bind(parts)
  parts.next = (...given) => {
    started = true
    return next(...given)
  }
  parts.return = (value) => {
    held.left = true
    if (held.reader) held.reader.cancel().catch(() => {})
    else if (!started) {
      started = true
      const stream = from instanceof Response ? from.body : from
      // A body that somebody else reads is theirs to close.
      if (stream && !stream.locked) stream.cancel().catch(() => {})
    }
    return back(value)
  }
  return parts
}

/** The events of a stream, and in `said` its ids and waits, also those that came with no data. */
export async function* eventsOf(from: Source, said: Said, held: Held = {}): AsyncGenerator<ServerEvent> {
  let event = ''
  let data: string[] = []
  for await (const line of linesOf(from, held)) {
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
 * connection, and so does `return()` on its iterator, also before the first part and while it waits
 * for the next. An abort is thrown as it is; a connection that is lost on the way throws a
 * `ToriokiError` of kind `'network'`.
 */
export function readEvents(from: Response | ReadableStream<Uint8Array>): AsyncIterable<ServerEvent> {
  const held: Held = {}
  return closing(from, held, eventsOf(from, {}, held))
}

/**
 * The lines of a stream of JSON (`application/x-ndjson`), each parsed: `for await (const line of
 * readLines<Part>(response))`. Empty lines are skipped, and `parse` takes the place of `JSON.parse`.
 * It closes and throws as `readEvents` does.
 */
export function readLines<T = unknown>(
  from: Response | ReadableStream<Uint8Array>,
  parse: (line: string) => T = JSON.parse,
): AsyncGenerator<T> {
  const held: Held = {}
  return closing(from, held, parsed(from, parse, held))
}

async function* parsed<T>(from: Source, parse: (line: string) => T, held: Held): AsyncGenerator<T> {
  for await (const line of linesOf(from, held)) {
    if (line.trim()) yield parse(line)
  }
}
