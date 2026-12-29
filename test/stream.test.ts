import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { followChanges } from '../src/browser.js'
import {
  createClient,
  memoryStore,
  readEvents,
  readLines,
  type ServerEvent,
  ToriokiError,
} from '../src/index.js'

const bytes = (text: string) => new TextEncoder().encode(text)

/** A body that a test writes to. `cancelled` says that the reader closed it. */
function body() {
  let controller!: ReadableStreamDefaultController<Uint8Array>
  const state = { cancelled: false, pulled: 0 }
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c
    },
    cancel() {
      state.cancelled = true
    },
  })
  return {
    stream,
    state,
    send: (text: string | Uint8Array) => controller.enqueue(typeof text === 'string' ? bytes(text) : text),
    end: () => controller.close(),
    fail: (error: unknown) => controller.error(error),
  }
}

const whole = (...parts: (string | Uint8Array)[]) => {
  const source = body()
  for (const part of parts) source.send(part)
  source.end()
  return source.stream
}

async function all<T>(from: AsyncIterable<T>): Promise<T[]> {
  const found: T[] = []
  for await (const one of from) found.push(one)
  return found
}

const sse = (stream: ReadableStream) =>
  new Response(stream, { headers: { 'content-type': 'text/event-stream' } })

describe('readEvents', () => {
  it('reads names, data of several lines, ids and waits', async () => {
    const events = await all(
      readEvents(
        whole(
          '\uFEFFretry: 50\ndata: one\ndata:two\n\nevent: done\nid: 7\ndata\n\n: a comment\n\ndata: x\n\n',
        ),
      ),
    )
    expect(events).toEqual([
      { event: 'message', data: 'one\ntwo', retry: 50 },
      { event: 'done', data: '', id: '7', retry: 50 },
      { event: 'message', data: 'x', id: '7', retry: 50 },
    ])
  })

  it('takes every end of line, also cut in two', async () => {
    const euro = bytes('data: €\r\r')
    const events = await all(
      readEvents(whole('data: a\r', '\ndata: b\r', '\n\r\n', euro.slice(0, 7), euro.slice(7))),
    )
    expect(events.map((event) => event.data)).toEqual(['a\nb', '€'])
  })

  it('leaves out an event that no empty line ended, and one with no data', async () => {
    expect(await all(readEvents(whole('event: a\n\ndata: half')))).toEqual([])
  })

  it('takes a Response, and gives nothing for one with no body', async () => {
    expect(await all(readEvents(sse(whole('data: 1\n\n'))))).toHaveLength(1)
    expect(await all(readEvents(new Response(null)))).toEqual([])
  })

  it('closes the connection when the loop is left', async () => {
    const source = body()
    source.send('data: 1\n\ndata: 2\n\n')
    for await (const _ of readEvents(source.stream)) break
    expect(source.state.cancelled).toBe(true)
  })

  it('gives a lost connection as a network error of the call', async () => {
    const source = body()
    const api = createClient({ fetch: async () => sse(source.stream) })
    const stream = await api.post<ReadableStream<Uint8Array>>('https://example.test/chat', { q: 1 })
    source.send('data: 1\n\n')
    const read: ServerEvent[] = []
    const failed = await (async () => {
      for await (const event of readEvents(stream)) {
        read.push(event)
        source.fail(new TypeError('terminated'))
      }
    })().catch((error: unknown) => error)
    expect(read).toHaveLength(1)
    expect(failed).toBeInstanceOf(ToriokiError)
    expect(failed).toMatchObject({ kind: 'network' })
    expect((failed as ToriokiError).request.url).toBe('https://example.test/chat')
  })

  it('throws an abort as it is', async () => {
    const source = body()
    const stop = new AbortController()
    const api = createClient({
      fetch: async (_, init) => {
        const signal = init?.signal ?? (_ as Request).signal
        signal.addEventListener('abort', () => source.fail(signal.reason))
        return sse(source.stream)
      },
    })
    const stream = await api<ReadableStream<Uint8Array>>('https://example.test/feed', { signal: stop.signal })
    const read = all(readEvents(stream)).catch((error: unknown) => error)
    stop.abort()
    expect(await read).toMatchObject({ name: 'AbortError' })
  })

  it('throws what a stream of its own throws', async () => {
    const source = body()
    const read = all(readEvents(source.stream))
    source.fail(new RangeError('mine'))
    await expect(read).rejects.toThrow('mine')
  })
})

describe('readLines', () => {
  it('parses each line, skips empty ones and takes the last with no end', async () => {
    expect(await all(readLines(whole('{"a":1}\n\n', '  \n{"a"', ':2}')))).toEqual([{ a: 1 }, { a: 2 }])
  })

  it('parses as it is told to', async () => {
    expect(await all(readLines(whole('1\n2\n'), (line) => `<${line}>`))).toEqual(['<1>', '<2>'])
  })
})

describe('followChanges', () => {
  const feeds: ReturnType<typeof body>[] = []
  const asked: Headers[] = []
  const modes: RequestCache[] = []
  let status = 200
  let type = 'text/event-stream'

  const api = createClient({
    baseURL: 'https://example.test',
    fetch: async (input, init) => {
      const request = new Request(input as Request, init)
      asked.push(request.headers)
      modes.push(request.cache)
      if (status !== 200) return new Response(null, { status })
      const feed = body()
      feeds.push(feed)
      request.signal.addEventListener('abort', () => feed.fail(request.signal.reason))
      return new Response(feed.stream, { headers: { 'content-type': type } })
    },
  })
  const dropped = vi.spyOn(api, 'invalidate')
  const later = (ms = 0) => vi.advanceTimersByTimeAsync(ms)
  let stop = () => {}

  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('window', {})
    vi.stubGlobal('document', {})
    vi.spyOn(Math, 'random').mockReturnValue(1)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    feeds.length = 0
    asked.length = 0
    status = 200
    type = 'text/event-stream'
    dropped.mockClear()
  })
  afterEach(() => {
    stop()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.mocked(Math.random).mockRestore()
    vi.mocked(console.error).mockRestore()
  })

  it('drops at an event, and not when it opens', async () => {
    stop = followChanges(api, '/changes', { drops: '/todos' })
    await later()
    expect(dropped).not.toHaveBeenCalled()
    feeds[0]!.send('data: {}\n\n')
    await later()
    expect(dropped.mock.calls).toEqual([['/todos']])
    expect(asked[0]!.get('accept')).toBe('text/event-stream')
    expect(modes[0]).toBe('no-store')
    expect(asked[0]!.get('last-event-id')).toBeNull()
  })

  it('drops what `change` gives for an event, and nothing for nothing', async () => {
    stop = followChanges(api, '/changes', {
      drops: '/projects',
      change: ({ data }) => (data === 'no' ? undefined : `/projects/${JSON.parse(data)}`),
    })
    await later()
    feeds[0]!.send('data: no\n\ndata: 4\n\ndata: broken\n\n')
    await later()
    // The last one could not be read, so all of it goes.
    expect(dropped.mock.calls).toEqual([['/projects/4'], ['/projects']])
  })

  it('gives the id of the write that an event speaks of, and none where the event has none', async () => {
    stop = followChanges(api, '/changes', {
      drops: '/todos',
      writeId: ({ data }) => JSON.parse(data).write,
    })
    await later()
    feeds[0]!.send('data: {"write":"abc"}\n\ndata: {}\n\ndata: {"write":""}\n\ndata: broken\n\n')
    await later()
    // The last one could not be read: all of it goes, as with no id.
    expect(dropped.mock.calls).toEqual([['/todos', { writeId: 'abc' }], ['/todos'], ['/todos'], ['/todos']])
  })

  it('opens again with the last id, after the wait of the server, and drops all', async () => {
    stop = followChanges(api, '/changes', { drops: '/todos', request: { headers: { 'x-a': '1' } } })
    await later()
    feeds[0]!.send('retry: 5000\nid: 3\n\n')
    feeds[0]!.end()
    await later(4999)
    expect(feeds).toHaveLength(1)
    await later(1)
    expect(feeds).toHaveLength(2)
    expect(asked[1]!.get('last-event-id')).toBe('3')
    expect(asked[1]!.get('x-a')).toBe('1')
    expect(dropped.mock.calls).toEqual([['/todos']])
  })

  it('waits longer after each failure, and drops at the first that opens', async () => {
    status = 503
    stop = followChanges(api, '/changes', { drops: '/todos' })
    await later()
    await later(1000)
    await later(2000)
    expect(asked).toHaveLength(3)
    status = 200
    await later(3999)
    expect(feeds).toHaveLength(0)
    await later(1)
    expect(feeds).toHaveLength(1)
    expect(dropped.mock.calls).toEqual([['/todos']])
    expect(console.error).toHaveBeenCalledTimes(1)
  })

  it('takes only an event stream, and drops nothing for another answer', async () => {
    type = 'text/html'
    stop = followChanges(api, '/changes', { drops: '/todos' })
    await later()
    await later(1000)
    expect(feeds).toHaveLength(2)
    expect(feeds[0]!.state.cancelled).toBe(true)
    expect(dropped).not.toHaveBeenCalled()
    expect(console.error).toHaveBeenCalledTimes(1)
    type = 'text/event-stream; charset=utf-8'
    await later(2000)
    feeds[2]!.send('data: 1\n\n')
    await later()
    expect(dropped.mock.calls).toEqual([['/todos'], ['/todos']])
  })

  it('does not ask at once when the server asks for a wait that no timer holds', async () => {
    stop = followChanges(api, '/changes', { drops: '/todos' })
    await later()
    feeds[0]!.send('retry: 3000000000\n\n')
    feeds[0]!.end()
    await later(60_000)
    expect(feeds).toHaveLength(1)
  })

  it('says nothing of a connection that is lost', async () => {
    stop = followChanges(api, '/changes', { drops: '/todos' })
    await later()
    feeds[0]!.fail(new TypeError('cut'))
    await later(1000)
    expect(feeds).toHaveLength(2)
    expect(console.error).not.toHaveBeenCalled()
  })

  it('begins small again after a connection that lasted', async () => {
    status = 503
    stop = followChanges(api, '/changes', { drops: '/todos' })
    await later(3000)
    status = 200
    await later(4000)
    await later(10_000)
    feeds[0]!.fail(new TypeError('lost'))
    await later(1000)
    expect(feeds).toHaveLength(2)
  })

  it('ends at a 204', async () => {
    status = 204
    stop = followChanges(api, '/changes', { drops: '/todos' })
    await later(60_000)
    expect(asked).toHaveLength(1)
    expect(dropped).not.toHaveBeenCalled()
  })

  it('closes the connection and asks no more when stopped, also while it waits', async () => {
    stop = followChanges(api, '/changes', { drops: '/todos' })
    await later()
    stop()
    await later(60_000)
    expect(feeds).toHaveLength(1)
    expect(console.error).not.toHaveBeenCalled()

    status = 503
    const other = followChanges(api, '/changes', { drops: '/todos' })
    await later()
    other()
    await later(60_000)
    expect(asked).toHaveLength(2)
  })

  it('does nothing where there is no page', async () => {
    vi.unstubAllGlobals()
    stop = followChanges(api, '/changes', { drops: '/todos' })
    await later(1000)
    expect(asked).toHaveLength(0)
  })
})

describe('an answer over `maxBodySize` that no header gave the length of', () => {
  const answer = (...parts: string[]) => {
    const source = body()
    for (const part of parts) source.send(part)
    return source
  }
  const text = (stream: ReadableStream) =>
    new Response(stream, { headers: { 'content-type': 'text/plain', 'cache-control': 'max-age=60' } })

  it('is handed on before it was read to its end, and is not kept', async () => {
    const store = memoryStore()
    const source = answer('12345', '678')
    const api = createClient({
      fetch: async () => text(source.stream),
      cache: { store, shared: false, maxBodySize: 6, staleTime: 60_000 },
    })
    const response = await api.fetch('https://example.test/long')
    // The body has not ended, and the answer is there.
    source.send('90')
    source.end()
    expect(await response.text()).toBe('1234567890')
    expect(await api.peek('https://example.test/long')).toBeUndefined()
  })

  it('gives each of two that asked at once the whole answer', async () => {
    let asked = 0
    const api = createClient({
      fetch: async () => {
        asked++
        return text(whole('long ', 'answer'))
      },
      cache: { shared: false, maxBodySize: 3 },
    })
    const both = await Promise.all([api('https://example.test/long'), api('https://example.test/long')])
    expect(both).toEqual(['long answer', 'long answer'])
    expect(asked).toBe(2)
  })

  it('counts characters, not bytes', async () => {
    let asked = 0
    const api = createClient({
      fetch: async () => {
        asked++
        return text(whole('€€€€'))
      },
      cache: { shared: false, maxBodySize: 4, staleTime: 60_000 },
    })
    expect(await api('https://example.test/euro')).toBe('€€€€')
    expect(await api('https://example.test/euro')).toBe('€€€€')
    expect(asked).toBe(1)
  })

  it('drops what was kept before it grew', async () => {
    let value = 'short'
    const api = createClient({
      fetch: async () => text(whole(value)),
      cache: { shared: false, maxBodySize: 8, staleTime: 60_000 },
    })
    expect(await api('https://example.test/grows')).toBe('short')
    value = 'much longer now'
    expect(await api('https://example.test/grows', { cache: 'reload' })).toBe('much longer now')
    expect(await api.peek('https://example.test/grows')).toBeUndefined()
  })
})
