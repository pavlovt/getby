// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { bare, exportsOf } from './support/declarations.js'

describe('the files for coding assistants', () => {
  it('llms.txt is what the docs make', () => {
    expect(() =>
      execFileSync(process.execPath, ['scripts/llms.mjs', '--check'], { stdio: 'pipe' }),
    ).not.toThrow()
  })

  it('the examples are linked at the tag of this version', () => {
    const { version } = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string }
    const tags = [...readFileSync('docs/examples.md', 'utf8').matchAll(/\/torioki\/tree\/([^/)]+)\//g)]
    expect(tags.length).toBeGreaterThan(0)
    expect(new Set(tags.map((found) => found[1]))).toEqual(new Set([`v${version}`]))
  })
})

describe('the types, which an assistant reads', () => {
  it('have a doc comment on every export, and on every option and member of one', () => {
    const out = '.tmp/declarations'
    execFileSync(process.execPath, [
      'node_modules/typescript/bin/tsc',
      '-p',
      'tsconfig.build.json',
      '--emitDeclarationOnly',
      '--outDir',
      out,
    ])
    const { exports } = JSON.parse(readFileSync('package.json', 'utf8'))
    const entries = Object.values<{ types: string }>(exports).map((one) => one.types.replace('./dist', out))
    const names = entries.flatMap((entry) => exportsOf(entry).map((name) => ({ entry, name })))
    expect(names.length).toBeGreaterThan(80)
    expect([...new Set(names.flatMap(({ entry, name }) => bare(entry, name)))]).toEqual([])
  }, 60_000)
})
