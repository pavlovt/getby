/**
 * One server: the API under `/api`, the files of the build, and every other path rendered. The
 * pages have no `@angular/router`, so they are rendered with `renderApplication`; an app with the
 * router uses `AngularNodeAppEngine` of `@angular/ssr`, which gives `REQUEST` by itself.
 */
import { readFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { extname, join, resolve, sep } from 'node:path'
import { REQUEST, RESPONSE_INIT } from '@angular/core'
import { renderApplication } from '@angular/platform-server'
import { createWebRequestFromNodeRequest, writeResponseToNodeResponse } from '@angular/ssr/node'
import { backend } from './backend'
import bootstrap from './main.server'

const built = join(import.meta.dirname, '../browser')
const types: Record<string, string> = {
  '.css': 'text/css',
  '.ico': 'image/x-icon',
  '.js': 'text/javascript',
}

async function answer(incoming: IncomingMessage, outgoing: ServerResponse): Promise<void> {
  const request = createWebRequestFromNodeRequest(incoming)
  const { pathname } = new URL(request.url)
  if (pathname.startsWith('/api/')) {
    await writeResponseToNodeResponse(await (await backend).fetch(request), outgoing)
    return
  }
  if (extname(pathname)) {
    const file = resolve(built, `.${pathname}`)
    const found = file.startsWith(built + sep) ? await readFile(file).catch(() => undefined) : undefined
    const headers = { 'content-type': types[extname(pathname)] ?? 'application/octet-stream' }
    const response = found ? new Response(found, { headers }) : new Response(null, { status: 404 })
    await writeResponseToNodeResponse(response, outgoing)
    return
  }
  // `status` of `provideTorioki` writes here: a page of a todo that is not there answers with 404.
  const init: ResponseInit = {}
  const html = await renderApplication(bootstrap, {
    document: await readFile(join(import.meta.dirname, 'index.server.html'), 'utf8'),
    url: request.url,
    // The host is the visitor's word: only these are rendered.
    allowedHosts: ['localhost'],
    platformProviders: [
      { provide: REQUEST, useValue: request },
      { provide: RESPONSE_INIT, useValue: init },
    ],
  })
  await writeResponseToNodeResponse(
    new Response(html, { ...init, headers: { 'content-type': 'text/html; charset=utf-8' } }),
    outgoing,
  )
}

createServer((incoming, outgoing) => {
  answer(incoming, outgoing).catch((error) => {
    console.error(error)
    if (!outgoing.headersSent) outgoing.writeHead(500)
    outgoing.end()
  })
}).listen(Number(process.env.PORT ?? 4307))
