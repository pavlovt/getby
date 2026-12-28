import { buildApp } from 'example-api'
import type { RequestHandler } from './$types'

const app = buildApp()
const handler: RequestHandler = async ({ request }) => (await app).fetch(request)

export const GET = handler
// Any other method.
export const fallback = handler
