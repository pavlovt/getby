/** A write drops what it made old, and names drop answers that share no path. */
import assert from 'node:assert/strict'
import { createClient } from 'getby.js'
import { baseURL, fakeServer } from './server.ts'

const server = fakeServer(() => Response.json([]))
const api = createClient({ baseURL, fetch: server.fetch, cache: { staleTime: 60_000 } })

const read = async (path: string, tags?: string[]) => (await api.raw(path, { cache: { tags } })).cached

await read('/users')
await read('/users/7')
await read('/sales', ['reports'])
assert.equal(await read('/users'), true)

await api.patch('/users/7', { name: 'Ada' })
assert.equal(await read('/users/7'), false, 'the record is asked again')
assert.equal(await read('/users'), false, 'and the list above it')

await api.invalidate({ tags: ['reports'] })
assert.equal(await read('/sales', ['reports']), false)

await api.post('/analytics', { page: '/' }, { invalidates: false })
assert.equal(await read('/users'), true)
console.log('dropping: ok')
