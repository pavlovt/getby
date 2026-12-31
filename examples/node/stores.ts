/** A store is any object with these five functions. The stores of `hinojs/cache` are such. */
import assert from 'node:assert/strict'
import { createClient, memoryStore, type Store } from 'getby.js'
import { memoryStore as hinoStore } from 'hinojs/cache'
import { baseURL, fakeServer } from './server.ts'

const server = fakeServer(() => Response.json(1))

// Counts what goes in, around the store of torioki. Redis or a file would be written the same way.
const memory = memoryStore({ max: 100 })
let writes = 0
const counting: Store = {
  ...memory,
  set: (...parts) => {
    writes++
    return memory.set(...parts)
  },
  claim: async (key, ttl, tags) => {
    const fill = await memory.claim(key, ttl, tags)
    return async (value) => {
      if (value !== undefined) writes++
      await fill(value)
    }
  },
}

for (const store of [counting, hinoStore()]) {
  // A `fetch` of its own together with a `store` needs a scope: see server-cache.ts.
  const api = createClient({
    baseURL,
    fetch: server.fetch,
    cache: { store, staleTime: 60_000, scope: 'all' },
  })
  await api('/rates')
  await api('/rates')
}
assert.equal(writes, 1)
assert.equal(server.asked.length, 2)
console.log('stores: ok')
