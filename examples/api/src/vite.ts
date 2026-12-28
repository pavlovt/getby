/**
 * Puts the API under `/api` of a Vite server, for the apps that have no server of their own:
 * one process, one address, and the browser's cookies work as they are.
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { getRequestListener } from '@hono/node-server'
import { buildApp } from './app.js'

type Middleware = (request: IncomingMessage, response: ServerResponse, next: () => void) => void

export interface ViteServer {
  middlewares: { use(handler: Middleware): unknown }
}

export function apiPlugin() {
  const mount = async (server: ViteServer) => {
    const app = await buildApp()
    const listener = getRequestListener((request) => app.fetch(request))
    server.middlewares.use((request, response, next) => {
      if (request.url?.startsWith('/api/')) void listener(request, response)
      else next()
    })
  }
  return { name: 'example-api', configureServer: mount, configurePreviewServer: mount }
}
