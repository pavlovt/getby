import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type FollowOptions, followChanges } from '../src/browser.js'
import {
  createClient,
  GetbyError,
  memoryStore,
  readEvents,
  readLines,
  type ServerEvent,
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
    expect(failed).toBeInstanceOf(GetbyError)
    expect(failed).toMatchObject({ kind: 'network' })
    expect((failed as GetbyError).request.url).toBe('https://example.test/chat')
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

  it('sends the headers that a function gives, asked again for each connection', async () => {
    let token = 0
    const headers = async () => ({ authorization: `Bearer ${++token}` })
    stop = followChanges(api, '/changes', { drops: '/todos', request: { headers } })
    await later()
    feeds[0]!.send('id: 3\n\n')
    feeds[0]!.end()
    await later(1000)
    expect(asked.map((sent) => sent.get('authorization'))).toEqual(['Bearer 1', 'Bearer 2'])
    expect(asked.map((sent) => sent.get('accept'))).toEqual(['text/event-stream', 'text/event-stream'])
    expect(asked[1]!.get('last-event-id')).toBe('3')
  })

  it('takes a header of the client out with `null`, and sends none that is undefined', async () => {
    const one = api.create({ headers: { authorization: 'Bearer client' } })
    stop = followChanges(one, '/changes', {
      drops: '/todos',
      request: { headers: { authorization: null, 'x-a': undefined } },
    })
    await later()
    expect(asked[0]!.has('authorization')).toBe(false)
    expect(asked[0]!.has('x-a')).toBe(false)
  })

  it('opens again after an id that is not Latin-1, and sends its bytes', async () => {
    stop = followChanges(api, '/changes', { drops: '/todos' })
    await later()
    feeds[0]!.send('id: 日本é\n\n')
    feeds[0]!.end()
    await later(1000)
    expect(feeds).toHaveLength(2)
    const sent = asked[1]!.get('last-event-id')!
    expect(new TextDecoder().decode(Uint8Array.from(sent, (one) => one.charCodeAt(0)))).toBe('日本é')
    expect(console.error).not.toHaveBeenCalled()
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

  describe('shared', () => {
    const project = { drops: '/projects/1' }
    const stops: (() => void)[] = []
    const follow = (options: FollowOptions, url = '/changes', client = api) => {
      const off = followChanges(client, url, options)
      stops.push(off)
      return off
    }
    afterEach(() => {
      for (const off of stops.splice(0)) off()
    })

    it('is one stream for the calls of one client and URL, and one drop for an event', async () => {
      const first = follow(project)
      const second = follow(project)
      await later()
      expect(asked).toHaveLength(1)
      feeds[0]!.send('data: 1\n\n')
      await later()
      expect(dropped.mock.calls).toEqual([['/projects/1']])
      first()
      // Stopped twice, it does not stop for the other one.
      first()
      feeds[0]!.send('data: 2\n\n')
      await later()
      expect(dropped).toHaveBeenCalledTimes(2)
      second()
      follow(project)
      await later()
      expect(asked).toHaveLength(2)
    })

    it('is another stream for another URL, client or request', async () => {
      const header = () => ({ 'x-a': '1' })
      follow(project)
      follow(project, '/other')
      follow(project, '/changes', api.create())
      follow({ ...project, request: { query: { a: 1 } } })
      follow({ ...project, request: { query: { a: 1 } } })
      follow({ ...project, request: { onRequest: () => {} } })
      follow({ ...project, request: { onRequest: () => {} } })
      follow({ ...project, request: { onRequest: header as never } })
      follow({ ...project, request: { onRequest: header as never } })
      await later()
      expect(asked).toHaveLength(7)
    })

    it('says a drop that the store could not make, and goes on', async () => {
      follow(project)
      await later()
      dropped.mockRejectedValueOnce(new Error('the store is down'))
      feeds[0]!.send('data: 1\n\ndata: 2\n\n')
      await later()
      expect(dropped).toHaveBeenCalledTimes(2)
      expect(console.error).toHaveBeenCalledTimes(1)
    })

    it('joins what calls with other options drop, with the id of the event for all', async () => {
      follow({ drops: '/projects', change: ({ data }) => `/projects/${JSON.parse(data).id}` })
      follow({ drops: ['/tasks'], writeId: ({ data }) => JSON.parse(data).write })
      follow({ drops: '/none', change: () => undefined })
      await later()
      feeds[0]!.send('data: {"id":4,"write":"abc"}\n\n')
      await later()
      expect(dropped.mock.calls).toEqual([[['/projects/4', '/tasks'], { writeId: 'abc' }]])
      // One that cannot read an event: its own goes whole, and nothing is left out.
      dropped.mockClear()
      follow({
        drops: '/last',
        change: () => {
          throw new Error('mine')
        },
      })
      feeds[0]!.send('data: {"id":4,"write":"abd"}\n\n')
      await later()
      expect(dropped.mock.calls).toEqual([[['/projects/4', '/tasks', '/last']]])
    })

    it('stays for `linger`, and a page that starts meanwhile takes it over', async () => {
      const change = vi.fn(() => '/projects/1')
      const leave = follow({ ...project, change, linger: 1000, dropAtEnd: true })
      await later()
      leave()
      await later(500)
      // Still heard: nobody else is there.
      feeds[0]!.send('data: 1\n\n')
      await later()
      expect(change).toHaveBeenCalledTimes(1)
      const next = follow({ ...project, linger: 1000 })
      feeds[0]!.send('data: 2\n\n')
      await later()
      // The page that has gone is not asked any more.
      expect(change).toHaveBeenCalledTimes(1)
      expect(dropped).toHaveBeenCalledTimes(2)
      await later(5000)
      expect(asked).toHaveLength(1)
      expect(dropped).toHaveBeenCalledTimes(2)
      // What the first asked for is owed at the end, whoever ends it.
      next()
      await later(999)
      expect(dropped).toHaveBeenCalledTimes(2)
      await later(1)
      expect(dropped).toHaveBeenCalledTimes(3)
      follow(project)
      await later()
      expect(asked).toHaveLength(2)
    })

    it('drops at the end what nobody follows any more, also while others follow', async () => {
      const one = follow({ drops: '/projects', dropAtEnd: true })
      const two = follow({ drops: ['/tasks', '/projects'], dropAtEnd: true })
      const three = follow({ drops: '/people' })
      await later()
      one()
      expect(dropped).not.toHaveBeenCalled()
      two()
      expect(dropped.mock.calls).toEqual([[['/tasks', '/projects']]])
      three()
      expect(dropped).toHaveBeenCalledTimes(1)
    })

    it('opens at once for a page that comes while it waits after a failure', async () => {
      status = 503
      follow(project)
      await later(7000)
      expect(asked).toHaveLength(4)
      status = 200
      follow({ drops: '/tasks' })
      await later()
      expect(asked).toHaveLength(5)
      // It was away, for both.
      expect(dropped.mock.calls).toEqual([[['/projects/1', '/tasks']]])
      await later(60_000)
      expect(asked).toHaveLength(5)
    })

    it('drops what is owed at a 204 that answers the first connection', async () => {
      status = 204
      const first = follow({ ...project, dropAtEnd: true })
      follow({ drops: '/people' })
      await later()
      expect(dropped.mock.calls).toEqual([['/projects/1']])
      first()
      await later(60_000)
      expect(asked).toHaveLength(1)
      expect(dropped).toHaveBeenCalledTimes(1)
    })

    it('ends for all at a 204, drops what is owed, and a later call asks again', async () => {
      const first = follow({ ...project, dropAtEnd: true })
      follow({ drops: '/people' })
      await later()
      status = 204
      feeds[0]!.end()
      await later(1000)
      expect(asked).toHaveLength(2)
      expect(dropped.mock.calls).toEqual([['/projects/1']])
      status = 200
      follow(project)
      await later()
      expect(asked).toHaveLength(3)
      // The end of one that is over already ends nothing of the new one.
      first()
      feeds[1]!.send('data: 1\n\n')
      await later()
      expect(dropped).toHaveBeenCalledTimes(2)
    })

    it('is opened again as the next visitor when everything is dropped, and hears nothing of the one before', async () => {
      let visitor = 'ada'
      const seen: string[] = []
      const change = ({ data }: ServerEvent) => {
        seen.push(data)
        return '/projects/1'
      }
      const gone = vi.fn(() => '/projects/1')
      const client = api.create({ headers: () => ({ 'x-visitor': visitor }) })
      const leave = follow(
        { drops: '/before', change: gone, linger: 1000, dropAtEnd: true },
        '/changes',
        client,
      )
      follow({ ...project, change }, '/changes', client)
      await later()
      feeds[0]!.send('id: 9\ndata: of ada\n\n')
      await later()
      leave()
      visitor = 'bob'
      feeds[0]!.send('data: late, of ada\n\n')
      await client.invalidate()
      await later()
      expect(asked.map((headers) => headers.get('x-visitor'))).toEqual(['ada', 'bob'])
      expect(asked[1]!.get('last-event-id')).toBeNull()
      feeds[1]!.send('data: of bob\n\n')
      await later(5000)
      expect(seen.at(-1)).toBe('of bob')
      expect(seen.filter((data) => data.startsWith('late')).length).toBeLessThanOrEqual(1)
      expect(gone.mock.calls.length).toBeLessThanOrEqual(2)
      expect(asked).toHaveLength(2)
    })

    it('closes at once when everything is dropped and only a page that left was heard', async () => {
      const leave = follow({ ...project, linger: 1000, dropAtEnd: true })
      await later()
      leave()
      await api.invalidate()
      dropped.mockClear()
      await later(5000)
      expect(asked).toHaveLength(1)
      expect(dropped).not.toHaveBeenCalled()
      follow(project)
      await later()
      expect(asked).toHaveLength(2)
    })

    it('follows again from within what its own end or its own event sets off', async () => {
      const off = api.subscribe((event) => {
        if (event.type !== 'invalidate') return
        off()
        follow(project)
      })
      const leave = follow({ ...project, dropAtEnd: true })
      await later()
      leave()
      await later()
      expect(asked).toHaveLength(2)
      feeds.at(-1)!.send('data: 1\n\n')
      await later()
      expect(dropped).toHaveBeenCalledTimes(2)
    })
  })

  describe('`onRefused`', () => {
    const refused = (status: number) => expect.objectContaining({ name: 'GetbyError', kind: 'http', status })

    it('is given each refusal by a status, and nothing is logged', async () => {
      status = 401
      const onRefused = vi.fn()
      stop = followChanges(api, '/changes', { drops: '/todos', onRefused })
      await later()
      expect(onRefused.mock.calls).toEqual([[refused(401), 401]])
      expect(onRefused.mock.calls[0]![0]).toBeInstanceOf(GetbyError)
      status = 503
      await later(1000)
      expect(onRefused.mock.calls).toEqual([
        [refused(401), 401],
        [refused(503), 503],
      ])
      // It goes on, as nothing was answered.
      status = 200
      await later(2000)
      expect(feeds).toHaveLength(1)
      expect(console.error).not.toHaveBeenCalled()
    })

    it('is not called for a lost connection, nor for what is no event stream', async () => {
      const onRefused = vi.fn()
      const offline = createClient({
        baseURL: 'https://example.test',
        fetch: async () => {
          throw new TypeError('failed to fetch')
        },
      })
      const off = followChanges(offline, '/changes', { drops: '/todos', onRefused })
      await later(5000)
      off()
      stop = followChanges(api, '/changes', { drops: '/todos', onRefused })
      await later()
      feeds[0]!.fail(new TypeError('cut'))
      await later()
      expect(console.error).not.toHaveBeenCalled()
      type = 'text/html'
      await later(1000)
      expect(feeds).toHaveLength(2)
      expect(onRefused).not.toHaveBeenCalled()
    })

    it('is not called once the feed was stopped', async () => {
      const onRefused = vi.fn()
      let answer = (_: Response) => {}
      const slow = createClient({
        baseURL: 'https://example.test',
        fetch: () =>
          new Promise<Response>((resolve) => {
            answer = resolve
          }),
      })
      const off = followChanges(slow, '/changes', { drops: '/todos', onRefused })
      await later()
      off()
      answer(new Response(null, { status: 401 }))
      await later(60_000)
      // A page that left is heard for `linger`, and is not asked any more.
      status = 401
      followChanges(api, '/changes', { drops: '/todos', onRefused, linger: 1000 })()
      await later(60_000)
      expect(asked).toHaveLength(1)
      expect(onRefused).not.toHaveBeenCalled()
    })

    it('ends the feed with `false`, and drops what `dropAtEnd` asks for', async () => {
      status = 401
      stop = followChanges(api, '/changes', { drops: '/todos', onRefused: () => false, dropAtEnd: true })
      await later(120_000)
      expect(asked).toHaveLength(1)
      expect(dropped.mock.calls).toEqual([['/todos']])
      stop()
      expect(dropped).toHaveBeenCalledTimes(1)
      // Without `dropAtEnd` nothing is dropped, as with `stop()`. A later call asks again.
      stop = followChanges(api, '/changes', { drops: '/todos', onRefused: async () => false })
      await later(120_000)
      expect(asked).toHaveLength(2)
      expect(dropped).toHaveBeenCalledTimes(1)
    })

    it('is waited for before the next try', async () => {
      status = 401
      let signedIn = () => {}
      const onRefused = () =>
        new Promise<void>((resolve) => {
          signedIn = resolve
        })
      stop = followChanges(api, '/changes', { drops: '/todos', onRefused })
      await later(120_000)
      expect(asked).toHaveLength(1)
      status = 200
      signedIn()
      await later(1000)
      expect(feeds).toHaveLength(1)
    })

    it('ends the feed with `false` also when it dropped everything before', async () => {
      status = 401
      const onRefused = vi.fn(async () => {
        await api.invalidate()
        return false
      })
      stop = followChanges(api, '/changes', { drops: '/todos', onRefused })
      await later(120_000)
      expect(asked).toHaveLength(1)
      expect(onRefused).toHaveBeenCalledTimes(1)
    })

    it('goes on after one that throws or rejects, and logs what it threw', async () => {
      status = 401
      const onRefused = vi
        .fn()
        .mockImplementationOnce(() => {
          throw new Error('thrown')
        })
        .mockRejectedValueOnce(new Error('rejected'))
      stop = followChanges(api, '/changes', { drops: '/todos', onRefused })
      await later(1000)
      expect(vi.mocked(console.error).mock.calls).toEqual([[new Error('thrown')], [new Error('rejected')]])
      await later(2000)
      expect(onRefused).toHaveBeenCalledTimes(3)
    })

    it('is asked of each who follows, and `false` ends it for that one only', async () => {
      status = 401
      const leaves = vi.fn(() => false)
      const stays = vi.fn()
      const one = followChanges(api, '/changes', { drops: '/a', onRefused: leaves, dropAtEnd: true })
      const two = followChanges(api, '/changes', { drops: '/b', onRefused: stays })
      await later(1000)
      expect(leaves).toHaveBeenCalledTimes(1)
      expect(stays).toHaveBeenCalledTimes(2)
      expect(dropped.mock.calls).toEqual([['/a']])
      expect(console.error).not.toHaveBeenCalled()
      one()
      two()
      await later(60_000)
      expect(asked).toHaveLength(2)
    })

    it('hears of a status whatever the client makes of a failure', async () => {
      status = 401
      class Mine extends Error {}
      const onError = vi.fn()
      const mapped = api.create({ mapError: () => new Mine('mine'), onError })
      const onRefused = vi.fn()
      const one = followChanges(mapped, '/changes', { drops: '/todos', onRefused })
      await later()
      one()
      // The same error as the hooks get.
      expect(onRefused.mock.calls).toEqual([[onError.mock.calls[0]![0].error, 401]])
      expect(onRefused.mock.calls[0]![0]).toBeInstanceOf(Mine)

      const ignoring = api.create({ ignoreResponseError: true })
      const two = followChanges(ignoring, '/changes', { drops: '/todos', onRefused })
      await later()
      two()
      expect(onRefused.mock.calls[1]).toEqual([refused(401), 401])
      expect(console.error).not.toHaveBeenCalled()
    })

    it('does not take a lost connection for the refusal before it', async () => {
      let lost = false
      const mapped = createClient({
        baseURL: 'https://example.test',
        mapError: () => new Error('mine'),
        fetch: async () => {
          if (lost) throw new TypeError('failed to fetch')
          return new Response(null, { status: 401 })
        },
      })
      const onRefused = vi.fn()
      stop = followChanges(mapped, '/changes', { drops: '/todos', onRefused })
      await later()
      lost = true
      await later(10_000)
      expect(onRefused).toHaveBeenCalledTimes(1)
    })

    it.each([0, 60_000])('does not wait for one that was stopped, with a `linger` of %i', async (linger) => {
      status = 401
      const never = vi.fn(() => new Promise<void>(() => {}))
      const one = followChanges(api, '/changes', { drops: '/a', onRefused: never, linger })
      const two = followChanges(api, '/changes', { drops: '/b', onRefused: () => {} })
      await later(30_000)
      expect(asked).toHaveLength(1)
      one()
      await later()
      expect(asked).toHaveLength(2)
      await later(2000)
      expect(asked).toHaveLength(3)
      expect(never).toHaveBeenCalledTimes(1)
      two()
      // The `linger` ends before the next test, which follows the same feed.
      await later(60_000)
    })

    it('does not hold one who comes by the promise of another, which is asked once', async () => {
      status = 401
      let answer = (_: boolean) => {}
      const slow = vi.fn(
        () =>
          new Promise<boolean>((resolve) => {
            answer = resolve
          }),
      )
      const one = followChanges(api, '/changes', { drops: '/a', onRefused: slow, dropAtEnd: true })
      await later(30_000)
      const comes = vi.fn()
      const two = followChanges(api, '/changes', { drops: '/b', onRefused: comes })
      await later()
      expect(asked).toHaveLength(2)
      await later(2000)
      expect(asked).toHaveLength(3)
      expect(comes).toHaveBeenCalledTimes(2)
      expect(slow).toHaveBeenCalledTimes(1)
      // Its late answer counts.
      answer(false)
      await later()
      expect(dropped.mock.calls).toEqual([['/a']])
      one()
      two()
    })

    it('waits longer after each refusal also when everything is dropped for it', async () => {
      status = 401
      const onRefused = vi.fn(async () => {
        // With no wait between, this would never end.
        if (asked.length < 20) await api.invalidate()
      })
      stop = followChanges(api, '/changes', { drops: '/todos', onRefused })
      await later(999)
      expect(asked).toHaveLength(1)
      await later(1)
      expect(asked).toHaveLength(2)
      await later(1999)
      expect(asked).toHaveLength(2)
      await later(1)
      expect(asked).toHaveLength(3)
      // Once it was open, a drop of everything opens the next at once, as ever.
      status = 200
      await later(4000)
      expect(feeds).toHaveLength(1)
      await api.invalidate()
      await later()
      expect(feeds).toHaveLength(2)
    })

    it('opens at once when the sign-in that it waited for drops everything', async () => {
      status = 401
      const onRefused = async () => {
        await new Promise((resolve) => setTimeout(resolve, 5000))
        status = 200
        await api.invalidate()
      }
      stop = followChanges(api, '/changes', { drops: '/todos', onRefused })
      await later(4999)
      expect(asked).toHaveLength(1)
      await later(1)
      expect(feeds).toHaveLength(1)
      await later(60_000)
      expect(asked).toHaveLength(2)
    })

    it('leaves the refusal in the log for one who follows without it', async () => {
      status = 401
      const one = followChanges(api, '/changes', { drops: '/a', onRefused: () => false })
      const two = followChanges(api, '/changes', { drops: '/b' })
      await later(1000)
      expect(vi.mocked(console.error).mock.calls).toEqual([[refused(401)]])
      expect(asked).toHaveLength(2)
      one()
      two()
    })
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
