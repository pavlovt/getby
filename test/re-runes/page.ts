/**
 * The `document` of a browser, from Angular's own server platform. `@re-runes/core` asks for one
 * as it is loaded, and without one follows nothing: import this before anything else.
 */
// @ts-expect-error: its declarations are beside it under a name that TypeScript does not pair with it.
import domino from '../../node_modules/@angular/platform-server/third_party/domino/bundled-domino.mjs'

const document = (domino as { createDocument(html: string): Document }).createDocument(
  '<!doctype html><html><head></head><body></body></html>',
)
Object.assign(globalThis, { document })
