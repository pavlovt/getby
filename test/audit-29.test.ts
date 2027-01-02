import { afterEach, describe, expect, it, vi } from 'vitest'
import { type ClientEvent, createClient, type FetchOptions } from '../src/index.js'
import { memoryStore } from '../src/store.js'

// What was left open after the audit of 0.28.0, and decided then. Each of these failed before its change.

const json = (data: unknown, headers: Record<string, string> = {}, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', ...headers } })

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('which methods can be reads', () => {
  const made = () => {
    let n = 0
    const fetch = vi.fn(async () => json({ n: ++n }))
    const api = createClient({ baseURL: 'http://test', fetch, cache: { shared: false, staleTime: 60_000 } })
    const drops: ClientEvent[] = []
    api.subscribe((event) => {
      if (event.type === 'invalidate') drops.push(event)
    })
    return { api, fetch, drops }
  }

  it.each(['PUT', 'PATCH', 'DELETE'])('a %s that asks for the cache is still a write', async (method) => {
    const { api, fetch, drops } = made()
    const call = { method, body: { done: true }, cache: true } as const
    expect(await api('/todos/1', call)).toEqual({ n: 1 })
    // Sent again, and not answered with what the first one got.
    expect(await api('/todos/1', call)).toEqual({ n: 2 })
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(drops).toHaveLength(2)
    expect(await api.peek('/todos/1', call)).toBeUndefined()
  })

  it('also with cache options, as a helper may give to every call', async () => {
    const { api, fetch, drops } = made()
    await api.put('/todos/1', { done: true }, { cache: { staleTime: 30_000, tags: ['todos'] } })
    await api.put('/todos/1', { done: true }, { cache: { staleTime: 30_000, tags: ['todos'] } })
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(drops).toHaveLength(2)
  })

  it('a `POST` that asks for the cache reads, as before', async () => {
    const { api, fetch, drops } = made()
    await api.post('/search', { name: 'Ada' }, { cache: true })
    await api.post('/search', { name: 'Ada' }, { cache: true })
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(drops).toHaveLength(0)
  })
})

describe('the `Vary` of an answer', () => {
  /** An API that answers in the language it is asked in, and says so. */
  const news = (vary = 'Accept-Language') =>
    vi.fn(async (request: Request) => json({ lang: request.headers.get('accept-language') }, { vary }))
  const client = (fetch: FetchOptions['fetch'], cache: FetchOptions['cache'] & object = {}) =>
    createClient({ baseURL: 'http://test', fetch, cache: { shared: false, staleTime: 60_000, ...cache } })
  const lang = (value: string) => ({ headers: { 'accept-language': value } })

  it('another value of a header that it names is a miss', async () => {
    const fetch = news()
    const api = client(fetch)
    expect(await api('/news', lang('bg'))).toEqual({ lang: 'bg' })
    expect(await api('/news', lang('en'))).toEqual({ lang: 'en' })
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('the same value is answered from the cache', async () => {
    const fetch = news('accept-language, Origin')
    const api = client(fetch)
    await api('/news', lang('bg'))
    expect(await api('/news', lang('bg'))).toEqual({ lang: 'bg' })
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('a header that no call sends is the same each time', async () => {
    const fetch = news('Accept-Language, Origin, User-Agent')
    const api = client(fetch)
    await api('/news')
    await api('/news')
    expect(fetch).toHaveBeenCalledTimes(1)
    // And one that is sent now is another value than none.
    expect(await api('/news', lang('bg'))).toEqual({ lang: 'bg' })
  })

  it('a header that `vary` names has a key for each value, and both are kept', async () => {
    const fetch = news()
    const api = client(fetch, { vary: ['accept-language'] })
    await api('/news', lang('bg'))
    await api('/news', lang('en'))
    expect(await api('/news', lang('bg'))).toEqual({ lang: 'bg' })
    expect(await api('/news', lang('en'))).toEqual({ lang: 'en' })
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('`Accept-Encoding` is not compared: what is kept is the decoded text', async () => {
    const fetch = news('Accept-Encoding')
    const api = client(fetch)
    await api('/news', { headers: { 'accept-encoding': 'gzip' } })
    await api('/news', { headers: { 'accept-encoding': 'br' } })
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('two calls at once with two values get an answer each', async () => {
    const fetch = news()
    const api = client(fetch)
    const [bg, en] = await Promise.all([api('/news', lang('bg')), api('/news', lang('en'))])
    expect(bg).toEqual({ lang: 'bg' })
    expect(en).toEqual({ lang: 'en' })
  })

  it('a credential that it names is compared, and its text is not written to the store', async () => {
    const store = memoryStore()
    const set = vi.spyOn(store, 'set')
    const claimed: string[] = []
    const claim = store.claim.bind(store)
    store.claim = async (key, ttl, tags) => {
      const fill = await claim(key, ttl, tags)
      return (value) => {
        if (value !== undefined) claimed.push(value)
        return fill(value)
      }
    }
    let token = 'secret-of-ada'
    let n = 0
    const fetch = vi.fn(async () => json({ n: ++n }, { vary: 'Authorization' }))
    const headers = () => ({ authorization: `Bearer ${token}` })
    const mine = createClient({
      baseURL: 'http://test',
      fetch,
      headers,
      cache: { shared: false, staleTime: 60_000, store },
    })
    expect(await mine('/me')).toEqual({ n: 1 })
    expect(await mine('/me')).toEqual({ n: 1 })
    // Another account, with the same key: the client of a browser has no credential in it.
    token = 'secret-of-bob'
    expect(await mine('/me')).toEqual({ n: 2 })
    const written = [...claimed, ...set.mock.calls.map((call) => String(call[1]))].join('\n')
    expect(written).toContain('"vary"')
    expect(written).not.toContain('secret')
  })

  it('where a credential cannot be hashed, the answer is not kept', async () => {
    vi.stubGlobal('crypto', {})
    let n = 0
    const fetch = vi.fn(async () => json({ n: ++n }, { vary: 'Authorization, Accept' }))
    const api = createClient({
      baseURL: 'http://test',
      fetch,
      headers: { authorization: 'Bearer secret' },
      cache: { shared: false, staleTime: 60_000 },
    })
    expect(await api('/me')).toEqual({ n: 1 })
    expect(await api('/me')).toEqual({ n: 2 })
    // Two at once: the one who waited does not get the answer of the other either.
    const both = await Promise.all([api('/me'), api('/me')])
    expect(both.map((one) => (one as { n: number }).n).sort()).toEqual([3, 4])
    expect(await api.peek('/me')).toBeUndefined()
  })

  it('`staleIfError` does not give the answer of another value', async () => {
    let down = false
    const fetch = vi.fn(async (request: Request) => {
      if (down) throw new TypeError('down')
      return json({ lang: request.headers.get('accept-language') }, { vary: 'Accept-Language' })
    })
    const api = client(fetch, { staleTime: 0, staleIfError: true })
    await api('/news', lang('bg'))
    down = true
    expect(await api('/news', lang('bg'))).toEqual({ lang: 'bg' })
    await expect(api('/news', lang('en'))).rejects.toThrow('network error')
  })

  it('`staleWhileRevalidate` does not give the answer of another value', async () => {
    const fetch = news()
    const api = client(fetch, { staleTime: 0, staleWhileRevalidate: true })
    await api('/news', lang('bg'))
    expect(await api('/news', lang('en'))).toEqual({ lang: 'en' })
  })

  it('`only-if-cached` and `peek` find nothing for another value', async () => {
    const fetch = news()
    const api = client(fetch)
    await api('/news', lang('bg'))
    expect((await api.fetch('/news', { ...lang('en'), cache: 'only-if-cached' })).status).toBe(504)
    expect((await api.fetch('/news', { ...lang('bg'), cache: 'only-if-cached' })).status).toBe(200)
    expect(await api.peek('/news', lang('en'))).toBeUndefined()
    expect(await api.peek('/news', lang('bg'))).toBeDefined()
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('what is kept for another value is not asked about with its `ETag`', async () => {
    const seen: (string | null)[] = []
    const fetch = vi.fn(async (request: Request) => {
      seen.push(request.headers.get('if-none-match'))
      const asked = request.headers.get('accept-language')
      return json({ lang: asked }, { vary: 'Accept-Language', etag: `"${asked}"` })
    })
    const api = client(fetch, { staleTime: 0 })
    await api('/news', lang('bg'))
    await api('/news', lang('en'))
    await api('/news', lang('en'))
    expect(seen).toEqual([null, null, '"en"'])
  })

  it('a `304` keeps the values', async () => {
    const fetch = vi.fn(async (request: Request) => {
      const asked = request.headers.get('accept-language')
      if (request.headers.has('if-none-match')) {
        return new Response(null, { status: 304, headers: { etag: '"1"', vary: 'Accept-Language' } })
      }
      return json({ lang: asked }, { vary: 'Accept-Language', etag: '"1"' })
    })
    const api = client(fetch, { staleTime: 0 })
    await api('/news', lang('bg'))
    expect(await api('/news', lang('bg'))).toEqual({ lang: 'bg' })
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(await api('/news', lang('en'))).toEqual({ lang: 'en' })
  })

  it('is not read where a `key` function stands in place of the headers', async () => {
    const fetch = news()
    const api = client(fetch, { key: (request) => request.url })
    await api('/news', lang('bg'))
    expect(await api('/news', lang('en'))).toEqual({ lang: 'bg' })
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('what `api.set` wrote where nothing was kept is given for every value', async () => {
    const fetch = news()
    const api = client(fetch)
    await api.set('/news', { lang: 'by hand' })
    expect(await api('/news', lang('en'))).toEqual({ lang: 'by hand' })
    expect(fetch).not.toHaveBeenCalled()
  })
})

describe('a server that has a `window` and a `document`', () => {
  /** A process of Node that is no test, with the two globals of a page. */
  const onSuchAServer = async () => {
    vi.stubGlobal('window', {})
    vi.stubGlobal('document', {})
    vi.stubEnv('VITEST', '')
    vi.stubEnv('JEST_WORKER_ID', '')
    vi.stubEnv('NODE_ENV', 'production')
    vi.resetModules()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { createClient: create } = await import('../src/index.js')
    return { warn, create }
  }

  it('is told once that its client is taken for that of a browser', async () => {
    const { warn, create } = await onSuchAServer()
    create({ baseURL: 'http://test' })
    create({ baseURL: 'http://test' })
    expect(warn).toHaveBeenCalledTimes(1)
    expect(String(warn.mock.calls[0]![0])).toMatch(/shared: true/)
  })

  it.each([true, false])('says nothing where `shared` is said: %s', async (shared) => {
    const { warn, create } = await onSuchAServer()
    create({ baseURL: 'http://test', cache: { shared } })
    expect(warn).not.toHaveBeenCalled()
  })

  it('says nothing in a test, in Electron, or where the cache is off', async () => {
    const { warn, create } = await onSuchAServer()
    create({ baseURL: 'http://test', cache: false })
    vi.stubEnv('NODE_ENV', 'test')
    create({ baseURL: 'http://test' })
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubGlobal('process', { versions: { node: '24.0.0', electron: '40.0.0' }, env: {} })
    create({ baseURL: 'http://test' })
    expect(warn).not.toHaveBeenCalled()
  })
})
