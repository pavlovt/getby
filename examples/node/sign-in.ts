/** A token that runs out: one refresh for all the calls that wait, and each is sent again. */
import assert from 'node:assert/strict'
import { createClient } from 'getby.js'
import { baseURL, fakeServer } from './server.ts'

let refreshes = 0
const server = fakeServer((request) => {
  if (new URL(request.url).pathname === '/auth/refresh') {
    refreshes++
    return Response.json({ token: 'fresh' })
  }
  return request.headers.get('authorization') === 'Bearer fresh'
    ? Response.json('ok')
    : Response.json({ message: 'Token expired' }, { status: 401 })
})

let token = 'expired'
const api = createClient({
  baseURL,
  fetch: server.fetch,
  headers: () => ({ authorization: `Bearer ${token}` }),
  async onUnauthorized() {
    // Its own 401 must not wait for itself.
    const renewed = await api.post<{ token: string }>('/auth/refresh', {}, { onUnauthorized: false })
    token = renewed.token
  },
})

const answers = await Promise.all([api('/a'), api('/b'), api('/c')])
assert.deepEqual(answers, ['ok', 'ok', 'ok'])
assert.equal(refreshes, 1)
console.log('sign-in: ok')
