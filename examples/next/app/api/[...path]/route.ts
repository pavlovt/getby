/** The API of the examples, in the same server: one address, and the browser's cookies work as they are. */
import { buildApp } from 'example-api'

const app = buildApp()
const handler = async (request: Request): Promise<Response> => (await app).fetch(request)

export const dynamic = 'force-dynamic'
export { handler as GET, handler as PATCH, handler as POST }
