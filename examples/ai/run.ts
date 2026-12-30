/** Runs every script of `node/`, `sdk/`, `tools/` and `server/`. Each checks itself. */
import { readdirSync } from 'node:fs'
import { join } from 'node:path'

for (const folder of ['node', 'sdk', 'tools', 'server']) {
  for (const file of readdirSync(join(import.meta.dirname, folder)).sort()) {
    // `chat.ts` has decorators, which Node does not strip: `example-api` builds it.
    if (file.endsWith('.ts') && file !== 'chat.ts') await import(`./${folder}/${file}`)
  }
}
