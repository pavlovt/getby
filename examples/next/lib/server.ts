import { requestClient } from 'getby.js/next'

/**
 * The client of a request, for Server Components: `serverApi()` gives the same one to the layout and
 * the page of one request, with the visitor's cookies, and another to the next request.
 *
 * `ORIGIN` is where this server reaches itself. It is not taken from the `Host` of the request,
 * which the visitor writes.
 */
export const serverApi = requestClient({
  origin: process.env.ORIGIN ?? 'http://localhost:3000',
  // What a server action writes is dropped in the browser too: see `app/actions`.
  actionDrops: true,
})
