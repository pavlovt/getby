/** The readers at their edges: one that is left before its first part, and line ends of `\r` only. */
import { describe, expect, it } from 'vitest'
import { readEvents, readLines } from '../src/index.js'

/** A body that the test writes, and whether its reader left. */
function body() {
  let out!: ReadableStreamDefaultController<Uint8Array>
  const state = { cancelled: false }
  const stream = new ReadableStream<Uint8Array>({
    start: (controller) => {
      out = controller
    },
    cancel: () => {
      state.cancelled = true
    },
  })
  const encoder = new TextEncoder()
  return { stream, state, send: (text: string) => out.enqueue(encoder.encode(text)), end: () => out.close() }
}

const soon = <T>(promise: Promise<T>) =>
  Promise.race([promise, new Promise<'nothing yet'>((resolve) => setTimeout(resolve, 20, 'nothing yet'))])

describe('a reader that is left before its first part', () => {
  it.each([
    ['readEvents', readEvents],
    ['readLines', readLines],
  ])('%s closes the connection when its iterator is returned unread', async (_, read) => {
    const { stream, state } = body()
    const parts = read(new Response(stream))[Symbol.asyncIterator]()
    expect(await parts.return?.(undefined)).toEqual({ done: true, value: undefined })
    expect(state.cancelled).toBe(true)
    expect((await parts.next()).done).toBe(true)
  })

  it('leaves a body alone that somebody else reads', async () => {
    const { stream, state } = body()
    const theirs = stream.getReader()
    await readEvents(stream)[Symbol.asyncIterator]().return?.(undefined)
    expect(state.cancelled).toBe(false)
    theirs.releaseLock()
  })

  it('still closes once, by its loop, when it was read', async () => {
    const { stream, state, send } = body()
    send('data: a\n\ndata: b\n\n')
    for await (const event of readEvents(stream)) {
      expect(event.data).toBe('a')
      break
    }
    expect(state.cancelled).toBe(true)
  })
})

describe('line ends of `\\r` only', () => {
  it('give an event when its bytes have come, without waiting for more', async () => {
    const { stream, send, end } = body()
    const events = readEvents(stream)[Symbol.asyncIterator]()
    send('data: one\r\r')
    expect(await soon(events.next())).toEqual({ done: false, value: { event: 'message', data: 'one' } })
    send('data: two\r\r')
    expect(await soon(events.next())).toEqual({ done: false, value: { event: 'message', data: 'two' } })
    end()
    expect((await events.next()).done).toBe(true)
  })

  it('take a `\\n` at the start of the next part for the other half of a line end', async () => {
    const { stream, send, end } = body()
    const events = readEvents(stream)[Symbol.asyncIterator]()
    send('data: one\r')
    send('\ndata: more\r\n\r')
    send('\ndata: two\n\n')
    end()
    expect((await events.next()).value).toEqual({ event: 'message', data: 'one\nmore' })
    expect((await events.next()).value).toEqual({ event: 'message', data: 'two' })
    expect((await events.next()).done).toBe(true)
  })

  it('give a line of JSON at once', async () => {
    const { stream, send, end } = body()
    const lines = readLines<{ n: number }>(stream)
    send('{"n":1}\r')
    expect(await soon(lines.next())).toEqual({ done: false, value: { n: 1 } })
    end()
    expect((await lines.next()).done).toBe(true)
  })
})

describe('a reader whose body cannot be closed', () => {
  it('is returned unread all the same', async () => {
    const stream = new ReadableStream<Uint8Array>({
      cancel: () => {
        throw new Error('cannot be closed')
      },
    })
    const parts = readEvents(stream)[Symbol.asyncIterator]()
    expect(await parts.return?.(undefined)).toEqual({ done: true, value: undefined })
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
})
