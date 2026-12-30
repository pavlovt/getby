/**
 * One client serves many visitors on a server. A request with a credential is not cached unless it
 * says whose it is, so one visitor's answer never reaches another.
 */
import assert from 'node:assert/strict'
import { createClient, memoryStore } from 'getby.js'
import { baseURL, fakeServer } from './server.ts'

const server = fakeServer((request) => Response.json(request.headers.get('authorization')))
const store = memoryStore()

async function orders(user: string, scope?: string) {
  const api = createClient({
    baseURL,
    fetch: server.fetch,
    headers: { authorization: `Bearer ${user}` },
    cache: { store, staleTime: 60_000, scope },
  })
  return api<string>('/orders')
}

// Without a scope nothing is kept.
await orders('ada')
await orders('ada')
assert.equal(server.asked.length, 2)

// With one, each visitor has answers of their own.
assert.equal(await orders('ada', 'user-ada'), 'Bearer ada')
assert.equal(await orders('ada', 'user-ada'), 'Bearer ada')
assert.equal(server.asked.length, 3)
assert.equal(await orders('bob', 'user-bob'), 'Bearer bob')
assert.equal(server.asked.length, 4)
console.log('server-cache: ok')
