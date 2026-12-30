/** Calls give the parsed body. */
import assert from 'node:assert/strict'
import { createClient } from 'getby.js'
import { baseURL, fakeServer } from './server.ts'

interface User {
  id: number
  name: string
}

const server = fakeServer(async (request) => {
  if (request.method === 'POST') return Response.json({ id: 2, ...((await request.json()) as object) })
  return Response.json([{ id: 1, name: 'Ada' }])
})
const api = createClient({ baseURL, fetch: server.fetch, headers: { 'x-app': 'example' } })

const users = await api<User[]>('/users', { query: { page: 1, tag: ['a', 'b'] } })
assert.equal(users[0]?.name, 'Ada')

const made = await api.post<User>('/users', { name: 'Grace' })
assert.equal(made.name, 'Grace')

// The status and the headers, when they are needed.
const full = await api.raw<User[]>('/users')
assert.equal(full.status, 200)

assert.deepEqual(server.asked, ['GET /users?page=1&tag=a&tag=b', 'POST /users', 'GET /users'])
console.log('calls: ok')
