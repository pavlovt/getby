/** Runs every script of `node/`, `sdk/` and `tools/`. Each checks itself. */
import { readdirSync } from 'node:fs'
import { join } from 'node:path'

for (const folder of ['node', 'sdk', 'tools']) {
  for (const file of readdirSync(join(import.meta.dirname, folder)).sort()) {
    if (file.endsWith('.ts')) await import(`./${folder}/${file}`)
  }
}
