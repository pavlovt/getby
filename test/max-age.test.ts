import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { maxAgeOf } from '../src/cache.js'
import { type ClientOptions, createClient } from '../src/index.js'

/** A client whose answers have these headers and a number that grows, and what was asked of it. */
function server(headers: Record<string, string>, options: ClientOptions = {}) {
  const asked: Request[] = []
  let n = 0
  const answer = { headers: { ...headers }, status: 200 }
  const api = createClient({
    baseURL: 'https://site.test',
    cache: { followMaxAge: true },
    ...options,
    fetch: async (request) => {
      asked.push(request)
      if (answer.status === 304) return new Response(null, { status: 304, headers: answer.headers })
      return Response.json({ n: ++n }, { headers: answer.headers })
    },
  })
  return { api, asked, answer }
}

beforeEach(() => vi.useFakeTimers({ toFake: ['Date'], now: 1_000_000 }))
afterEach(() => vi.useRealTimers())

const later = (seconds: number) => vi.setSystemTime(Date.now() + seconds * 1000)

describe('cache.followMaxAge', () => {
  it('keeps an answer fresh for its `max-age`, less its `Age`', async () => {
    const { api, asked } = server({ 'cache-control': 'public, max-age=60', age: '20' })
    expect(await api('/a')).toEqual({ n: 1 })
    later(39)
    expect(await api('/a')).toEqual({ n: 1 })
    later(2)
    expect(await api('/a')).toEqual({ n: 2 })
    expect(asked).toHaveLength(2)
  })

  it('takes `max-age` in place of `staleTime`, and `staleTime` where the answer says nothing', async () => {
    const said = server(
      { 'cache-control': 'max-age=0' },
      { cache: { followMaxAge: true, staleTime: 60_000 } },
    )
    await said.api('/a')
    await said.api('/a')
    expect(said.asked).toHaveLength(2)

    const silent = server({}, { cache: { followMaxAge: true, staleTime: 60_000 } })
    await silent.api('/a')
    await silent.api('/a')
    expect(silent.asked).toHaveLength(1)
  })

  it('asks again for `no-cache`, and counts `s-maxage` first only for a client that is shared', async () => {
    const never = server(
      { 'cache-control': 'no-cache, max-age=60' },
      { cache: { followMaxAge: true, staleTime: 60_000 } },
    )
    await never.api('/a')
    await never.api('/a')
    expect(never.asked).toHaveLength(2)

    // Node is taken for a server, so the client is shared unless it says.
    const shared = server({ 'cache-control': 'max-age=60, s-maxage=0' })
    await shared.api('/a')
    await shared.api('/a')
    expect(shared.asked).toHaveLength(2)

    const own = server(
      { 'cache-control': 'max-age=60, s-maxage=0' },
      { cache: { followMaxAge: true, shared: false } },
    )
    await own.api('/a')
    await own.api('/a')
    expect(own.asked).toHaveLength(1)
  })

  it('is off unless it is asked for', async () => {
    const { api, asked } = server({ 'cache-control': 'max-age=60' }, { cache: {} })
    await api('/a')
    await api('/a')
    expect(asked).toHaveLength(2)
  })

  it('reads the number as servers write it', () => {
    const of = (value: string, shared = false) => maxAgeOf([['cache-control', value]], shared)
    expect(of('max-age="30"')).toBe(30_000)
    expect(of('MAX-AGE = 5, must-revalidate')).toBe(5000)
    expect(of('s-maxage=9', true)).toBe(9000)
    expect(of('s-maxage=9')).toBeUndefined()
    expect(of('max-age=')).toBeUndefined()
    expect(of('private')).toBeUndefined()
    expect(maxAgeOf([], false)).toBeUndefined()
    expect(
      maxAgeOf(
        [
          ['cache-control', 'max-age=10'],
          ['age', '30'],
        ],
        false,
      ),
    ).toBe(0)
  })
})

describe('the headers of a `304`', () => {
  it('are written over those of what is kept, with the new `ETag` and `max-age`', async () => {
    const { api, asked, answer } = server(
      { etag: '"1"', 'cache-control': 'max-age=10', 'x-one': 'kept' },
      { cache: { followMaxAge: true, shared: false } },
    )
    await api('/a')
    answer.status = 304
    answer.headers = { etag: '"2"', 'cache-control': 'max-age=100' }
    later(11)
    expect(await api('/a')).toEqual({ n: 1 })
    expect(asked[1]!.headers.get('if-none-match')).toBe('"1"')
    // Fresh for the `max-age` of the `304`.
    later(90)
    expect(await api('/a')).toEqual({ n: 1 })
    expect(asked).toHaveLength(2)
    later(20)
    const response = await api.fetch('/a')
    expect(asked[2]!.headers.get('if-none-match')).toBe('"2"')
    expect(response.headers.get('x-one')).toBe('kept')
    expect(response.headers.get('cache-control')).toBe('max-age=100')
    expect(response.headers.get('content-type')).toContain('application/json')
  })

  it('drop an `Age` of the answer before', async () => {
    const { api, asked, answer } = server(
      { etag: '"1"', 'cache-control': 'max-age=100', age: '90' },
      { cache: { followMaxAge: true, shared: false } },
    )
    await api('/a')
    answer.status = 304
    answer.headers = { etag: '"1"' }
    later(11)
    await api('/a')
    later(90)
    await api('/a')
    expect(asked).toHaveLength(2)
  })
})

// A-40 of the second audit of 2027-01-02.
describe('cache.followMaxAge, of headers that say it wrong', () => {
  it('takes a `max-age` that is not a number as none, not as the digits that it begins with', async () => {
    const of = (value: string, shared = false) => maxAgeOf([['cache-control', value]], shared)
    expect(of('max-age=60abc')).toBeUndefined()
    expect(of('max-age=1.5')).toBeUndefined()
    expect(of('max-age=-5')).toBeUndefined()
    expect(of('max-age="60"x')).toBeUndefined()
    expect(of('max-age=60abc, public')).toBeUndefined()
    expect(of('s-maxage=1x, max-age=600', true)).toBe(600_000)
    // What is a number stays one.
    expect(of('max-age=60')).toBe(60_000)
    expect(of('max-age = "60" , public')).toBe(60_000)
    expect(of('public,max-age=60')).toBe(60_000)
    const { api, asked } = server({ 'cache-control': 'max-age=60abc' })
    await api('/a')
    await api('/a')
    expect(asked).toHaveLength(2)
  })

  it('does not keep an answer for longer because its `Age` is below 0', async () => {
    expect(
      maxAgeOf(
        [
          ['cache-control', 'max-age=1'],
          ['age', '-600'],
        ],
        false,
      ),
    ).toBe(1000)
    const { api, asked } = server({ 'cache-control': 'max-age=1', age: '-600' })
    await api('/a')
    later(2)
    await api('/a')
    expect(asked).toHaveLength(2)
  })
})
