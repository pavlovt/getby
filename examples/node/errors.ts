/** A status outside 200 to 299, a timeout and a body that cannot be parsed throw a `ToriokiError`. */
import assert from 'node:assert/strict'
import { createClient, ToriokiError } from 'getby.js'
import { baseURL, fakeServer } from './server.ts'

const server = fakeServer(async (request) => {
  if (request.url.endsWith('/slow')) await new Promise((resolve) => setTimeout(resolve, 200))
  return Response.json({ message: 'No such user' }, { status: 404 })
})
const api = createClient({ baseURL, fetch: server.fetch })

try {
  await api('/users/9')
  assert.fail('it threw')
} catch (error) {
  assert(error instanceof ToriokiError)
  assert.equal(error.kind, 'http')
  assert.equal(error.status, 404)
  assert.deepEqual(error.data, { message: 'No such user' })
}

await assert.rejects(api('/slow', { timeout: 20 }), (error: ToriokiError) => error.kind === 'timeout')

// Or ask for the status instead of an error, as with ofetch.
const found = await api.raw('/users/9', { ignoreResponseError: true })
assert.equal(found.ok, false)
assert.deepEqual(found.data, { message: 'No such user' })

// `api.fetch` is like `fetch`: any status is a `Response`.
assert.equal((await api.fetch('/users/9')).status, 404)
console.log('errors: ok')
