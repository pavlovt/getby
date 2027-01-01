import { credentialsOf } from './cache.js'

/*
 * A cookie that the API sets while a page is rendered, such as of a session that it renews. No
 * entry exports this file: `getby.js/nuxt` and `getby.js/angular` put it on the answer of the page.
 */

/** What the answer of a page says once it has a cookie: it is that visitor's, for every cache on the way. */
export const PRIVATE = 'private, no-store'

/**
 * The `Set-Cookie` headers of `answer` that are for the visitor of the page. `sent` is the request
 * as it went to the site's own origin, and `own` the cookie of the visitor. Only of a call that
 * carried just that: the session of a call as another account, or as nobody, is not this visitor's.
 * With an `authorization` or an API key beside the cookie the API may have taken either.
 */
export function renewedBy(answer: Response, sent: Request, own: string | null | undefined): string[] {
  if (!own || sent.headers.get('cookie') !== own || credentialsOf(sent.headers, ['cookie']) !== '') return []
  // Led elsewhere: the cookies are of whoever answered there.
  if (answer.redirected && new URL(answer.url).origin !== new URL(sent.url).origin) return []
  return answer.headers.getSetCookie()
}
