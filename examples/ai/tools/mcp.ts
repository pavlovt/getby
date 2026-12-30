/** The MCP client with torioki's `fetch`, against the tools that Hino's `mcp()` serves. */
import assert from 'node:assert/strict'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { buildApp } from 'example-api'
import { createClient } from 'getby.js'

const app = await buildApp()
const fetch = async (request: Request) => app.fetch(request)
const signIn = await createClient({ fetch }).raw('https://api.test/api/sign-in', {
  method: 'POST',
  body: { name: 'ada' },
})
const cookie = signIn.headers.get('set-cookie')!.split(';')[0]!

// A time limit and the retries of torioki, under the MCP client.
const api = createClient({ fetch, invalidates: false, timeout: 10_000, retry: 2 })
const client = new Client({ name: 'example', version: '1.0.0' })
await client.connect(
  new StreamableHTTPClientTransport(new URL('https://api.test/api/mcp'), {
    fetch: api.fetch,
    requestInit: { headers: { cookie } },
  }),
)

const { tools } = await client.listTools()
assert.deepEqual(tools.map((tool) => tool.name).sort(), ['todo_add', 'todo_get', 'todo_list', 'todo_patch'])

const open = await client.callTool({ name: 'todo_list', arguments: { status: 'open' } })
assert.match(JSON.stringify(open.content), /Try the cache/)
await client.close()
console.log('tools mcp: ok')
