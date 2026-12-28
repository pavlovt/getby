/**
 * Writes `openapi.json`, the description of the example API. Hino makes it from the routes; any
 * OpenAPI document does for what follows. `pnpm generate` then makes `schema.d.ts` from it, with
 * openapi-typescript.
 */
import { writeFileSync } from 'node:fs'
import { buildApp } from 'example-api'
import { createOpenApiDocument } from 'hinojs/openapi'

const document = createOpenApiDocument(await buildApp(), { info: { title: 'Todos', version: '1.0.0' } })
writeFileSync(new URL('openapi.json', import.meta.url), `${JSON.stringify(document, null, 2)}\n`)
