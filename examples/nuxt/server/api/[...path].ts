/** The API of the examples, in the same server: one address, and the browser's cookies work as they are. */
import { buildApp } from 'example-api'

const app = buildApp()

export default defineEventHandler(async (event) => (await app).fetch(toWebRequest(event)))
