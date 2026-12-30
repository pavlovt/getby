/** Runs every script here. Each checks itself. */
import { readdirSync } from 'node:fs'

const skip = ['run.ts', 'server.ts']
for (const file of readdirSync(import.meta.dirname).sort()) {
  if (file.endsWith('.ts') && !skip.includes(file)) await import(`./${file}`)
}
