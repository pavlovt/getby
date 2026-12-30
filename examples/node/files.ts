/** A plain object with a file in it is sent as a form. */
import assert from 'node:assert/strict'
import { createClient } from 'getby.js'
import { baseURL, fakeServer } from './server.ts'

const server = fakeServer(async (request) => {
  const form = await request.formData()
  return Response.json({ title: form.get('title'), size: (form.get('file') as Blob).size })
})
const api = createClient({ baseURL, fetch: server.fetch })

const saved = await api.post<{ title: string; size: number }>('/files', {
  title: 'Report',
  file: new Blob(['hello']),
})
assert.deepEqual(saved, { title: 'Report', size: 5 })
console.log('files: ok')
