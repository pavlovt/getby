/** The API of the examples, in the same server: one address, and the browser's cookies work as they are. */
import { buildApp } from 'example-api'

const app = buildApp()

export default defineEventHandler(async (event) => {
  // h3 1 gives the request no signal, and goes on reading an answer that nobody takes: without
  // this, the API never hears that the reader of a stream left.
  const left = new AbortController()
  event.node.res.once('close', () => {
    if (!event.node.res.writableFinished) left.abort()
  })
  return (await app).fetch(new Request(toWebRequest(event), { signal: left.signal }))
})
