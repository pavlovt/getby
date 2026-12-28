import { describe, expect, it, vi } from 'vitest'
import { createClient, memoryStore, ToriokiError } from '../src/index.js'

/** A server that takes one token at a time, and a client that keeps the one it has. */
function setup(options: { refreshFails?: boolean; delay?: number } = {}) {
  let valid = 'new'
  let token = 'old'
  const asked: string[] = []
  const fetch = async (request: Request) => {
    const url = new URL(request.url)
    const sent = request.headers.get('authorization')
    asked.push(`${request.method} ${url.pathname} ${sent}`)
    await new Promise((resolve) => setTimeout(resolve, options.delay ?? 1))
    if (url.pathname === '/refresh') {
      return options.refreshFails ? new Response('no', { status: 401 }) : Response.json({ token: valid })
    }
    if (sent !== valid) return Response.json({ message: 'expired' }, { status: 401 })
    return Response.json({ path: url.pathname, body: await request.clone().text() })
  }
  const refresh = vi.fn(async () => {
    token = (await api.post<{ token: string }>('/refresh', {}, { onUnauthorized: false })).token
  })
  const api = createClient({
    baseURL: 'https://a.test',
    fetch,
    headers: () => ({ authorization: token }),
    cache: { shared: false, staleTime: 60_000 },
    onUnauthorized: refresh,
  })
  return { api, asked, refresh, expire: () => (valid = 'newer') }
}

const count = (asked: string[], start: string) => asked.filter((line) => line.startsWith(start)).length

describe('onUnauthorized', () => {
  it('signs in again and sends the call once more, with the headers made again', async () => {
    const { api, asked, refresh } = setup()
    expect(await api<{ path: string }>('/a')).toMatchObject({ path: '/a' })
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(asked).toEqual(['GET /a old', 'POST /refresh old', 'GET /a new'])
  })

  it('runs once for ten calls that wait', async () => {
    const { api, asked, refresh } = setup()
    await Promise.all(Array.from({ length: 10 }, (_, n) => api(`/a${n}`)))
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(count(asked, 'POST /refresh')).toBe(1)
    expect(count(asked, 'GET')).toBe(20)
  })

  it('runs once for calls that share a request, which sends no extra ones', async () => {
    const { api, asked, refresh } = setup()
    const answers = await Promise.all([api('/a'), api('/a'), api('/a')])
    expect(answers).toHaveLength(3)
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(count(asked, 'GET /a old')).toBe(1)
    expect(count(asked, 'GET /a new')).toBe(1)
  })

  it('does not run again for a call that was refused before the last sign-in ended', async () => {
    const { api, refresh } = setup({ delay: 5 })
    const slow = api('/slow', { fetch: undefined })
    await api('/fast')
    await slow
    expect(refresh).toHaveBeenCalledTimes(1)
  })

  it('does not run again for a sign-in that ended while the request was being built', async () => {
    const { api, refresh } = setup()
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    // Its headers are made at once, with the old token, and then it waits here.
    let first = true
    const slow = api('/slow', {
      onRequest: async () => {
        if (!first) return
        first = false
        await held
      },
    })
    await api('/fast')
    release()
    await slow
    expect(refresh).toHaveBeenCalledTimes(1)
  })

  it('stores nothing of the 401, and what comes after is cached', async () => {
    const { api, asked } = setup()
    await api('/a')
    await api('/a')
    expect(count(asked, 'GET /a')).toBe(2)
    expect((await api.peek('/a'))?.data).toMatchObject({ path: '/a' })
  })

  it('gives the 401 when signing in fails, and tells onError why, once', async () => {
    const { api, refresh } = setup({ refreshFails: true })
    const onError = vi.fn()
    const calls = await Promise.allSettled([api('/a', { onError }), api('/b', { onError })])
    for (const call of calls) {
      expect(call.status).toBe('rejected')
      expect((call as PromiseRejectedResult).reason).toMatchObject({ status: 401 })
    }
    expect(refresh).toHaveBeenCalledTimes(1)
    const reasons = onError.mock.calls.map(([context]) => context.request.url)
    // The failed refresh once, and each of the two calls once.
    expect(reasons).toHaveLength(3)
  })

  it('gives a second 401 as it is', async () => {
    const asked = vi.fn(async () => new Response('', { status: 401 }))
    const signIn = vi.fn()
    const api = createClient({ baseURL: 'https://a.test', fetch: asked, onUnauthorized: signIn })
    await expect(api('/a')).rejects.toThrow(ToriokiError)
    expect(asked).toHaveBeenCalledTimes(2)
    expect(signIn).toHaveBeenCalledTimes(1)
  })

  it('sends nothing again when the hook says false', async () => {
    const asked = vi.fn(async () => new Response('', { status: 401 }))
    const api = createClient({ baseURL: 'https://a.test', fetch: asked, onUnauthorized: () => false })
    expect((await api.fetch('/a')).status).toBe(401)
    expect(asked).toHaveBeenCalledTimes(1)
  })

  it('sends a POST again with its body, and not one that can be read only once', async () => {
    const { api, asked } = setup()
    expect(await api.post('/pay', { n: 1 })).toMatchObject({ body: '{"n":1}' })
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('x'))
        controller.close()
      },
    })
    const other = setup()
    await expect(other.api.post('/pay', stream)).rejects.toMatchObject({ status: 401 })
    expect(other.refresh).not.toHaveBeenCalled()
    expect(count(asked, 'POST /pay')).toBe(2)
  })

  it('gives the hook a copy of the 401 to read', async () => {
    const seen: unknown[] = []
    const api = createClient({
      baseURL: 'https://a.test',
      fetch: async () => Response.json({ code: 'expired' }, { status: 401 }),
      onUnauthorized: async ({ response }) => {
        seen.push(await response.json())
        return false
      },
    })
    await expect(api('/a')).rejects.toMatchObject({ data: { code: 'expired' } })
    expect(seen).toEqual([{ code: 'expired' }])
  })

  it('works with a cache on a server: the scope stays the user', async () => {
    const store = memoryStore()
    let token = 'old'
    const api = createClient({
      baseURL: 'https://a.test',
      headers: () => ({ authorization: token }),
      fetch: async (request) =>
        request.headers.get('authorization') === 'old'
          ? new Response('', { status: 401 })
          : Response.json('ok'),
      cache: { store, scope: 'user-1', staleTime: 60_000 },
      onUnauthorized: () => {
        token = 'new'
      },
    })
    expect(await api('/a')).toBe('ok')
    expect((await api.raw('/a')).cached).toBe(true)
  })

  describe('the copies of a 401', () => {
    /** A server whose `401`s say whether their body was read or let go. */
    function refusing(options: { cache: boolean; timeout?: number; signIn?: () => unknown }) {
      const settled: boolean[] = []
      const refusal = () => {
        const index = settled.push(false) - 1
        const end = () => void settled.splice(index, 1, true)
        // In many parts: each copy takes one as soon as it is made.
        const parts = ['{"message":"expired"', ...Array.from({ length: 50 }, () => ' '), '}']
        const body = new ReadableStream({
          pull(controller) {
            controller.enqueue(new TextEncoder().encode(parts.shift()))
            if (parts.length > 0) return
            controller.close()
            end()
          },
          cancel: end,
        })
        return new Response(body, { status: 401, headers: { 'content-type': 'application/json' } })
      }
      let token = 'old'
      const signIn = vi.fn(async () => {
        await new Promise((resolve) => setTimeout(resolve, 5))
        if (options.signIn) return options.signIn()
        token = 'new'
      })
      const api = createClient({
        baseURL: 'https://a.test',
        headers: () => ({ authorization: token }),
        fetch: async (request) => {
          await new Promise((resolve) => setTimeout(resolve, 1))
          return request.headers.get('authorization') === 'new' ? Response.json('ok') : refusal()
        },
        cache: options.cache && { shared: false, staleTime: 60_000 },
        timeout: options.timeout,
        onUnauthorized: signIn,
      })
      return { api, settled, signIn }
    }
    const later = () => new Promise((resolve) => setTimeout(resolve, 5))

    it('are all read or let go after ten calls that shared a request', async () => {
      const { api, settled, signIn } = refusing({ cache: true })
      expect(await Promise.all(Array.from({ length: 10 }, () => api('/a')))).toHaveLength(10)
      await later()
      expect(signIn).toHaveBeenCalledTimes(1)
      expect(settled).toEqual([true])
    })

    it('are all read or let go after ten calls that each got their own', async () => {
      const { api, settled, signIn } = refusing({ cache: false })
      await Promise.all(Array.from({ length: 10 }, () => api('/a')))
      await later()
      expect(signIn).toHaveBeenCalledTimes(1)
      expect(settled).toEqual(Array.from({ length: 10 }, () => true))
    })

    it('are let go when the one who waited for them has left', async () => {
      const { api, settled } = refusing({ cache: true })
      const leaving = new AbortController()
      const calls = [api('/a'), api('/a', { signal: leaving.signal })]
      leaving.abort(new Error('left'))
      await expect(calls[1]).rejects.toThrow('left')
      expect(await calls[0]).toBe('ok')
      await later()
      expect(settled).toEqual([true])
    })

    it('are let go when the caller leaves while the hook runs', async () => {
      const { api, settled } = refusing({ cache: false })
      const leaving = new AbortController()
      const call = api('/a', { signal: leaving.signal })
      setTimeout(() => leaving.abort(new Error('left')), 3)
      await expect(call).rejects.toThrow('left')
      await later()
      expect(settled).toEqual([true])
    })

    it('are given to all who shared the request when signing in fails', async () => {
      const { api } = refusing({ cache: true, signIn: () => false })
      const calls = await Promise.allSettled(Array.from({ length: 3 }, () => api('/a')))
      for (const call of calls) {
        expect((call as PromiseRejectedResult).reason).toMatchObject({
          status: 401,
          data: { message: 'expired' },
        })
      }
    })

    it.each([true, false])('leave no time limit behind (cache: %s)', async (cache) => {
      vi.useFakeTimers()
      try {
        const { api } = refusing({ cache, timeout: 30_000 })
        const calls = Promise.all(Array.from({ length: 10 }, () => api('/a')))
        await vi.advanceTimersByTimeAsync(20)
        expect(await calls).toHaveLength(10)
        expect(vi.getTimerCount()).toBe(0)
      } finally {
        vi.useRealTimers()
      }
    })
  })
})
