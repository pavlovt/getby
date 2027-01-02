// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { bare, exportsOf } from './support/declarations.js'

describe('the files for coding assistants', () => {
  it('llms.txt is what the docs make', () => {
    expect(() =>
      execFileSync(process.execPath, ['scripts/llms.mjs', '--check'], { stdio: 'pipe' }),
    ).not.toThrow()
  })

  // In every page and the README: two pages were left at an older tag, where only `examples.md` was read.
  // A link at `main` is never old.
  it('the examples are linked at the tag of this version', () => {
    const { version } = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string }
    const pages = [
      'README.md',
      ...readdirSync('docs').flatMap((name) => (name.endsWith('.md') ? `docs/${name}` : [])),
    ]
    const tags = pages.flatMap((page) =>
      [...readFileSync(page, 'utf8').matchAll(/\/getby\/tree\/([^/)]+)\//g)].map(
        (found) => `${page}: ${found[1]}`,
      ),
    )
    expect(tags.filter((tag) => tag.startsWith('docs/examples.md: ')).length).toBeGreaterThan(0)
    expect(tags.filter((tag) => !tag.endsWith(`: v${version}`) && !tag.endsWith(': main'))).toEqual([])
  })
})

describe('the types, which an assistant reads', () => {
  const out = '.tmp/declarations'
  /** Every name that an entry of the package exports. */
  const exported = () => {
    const { exports } = JSON.parse(readFileSync('package.json', 'utf8'))
    const entries = Object.values<{ types: string }>(exports).map((one) => one.types.replace('./dist', out))
    return entries.flatMap((entry) => exportsOf(entry).map((name) => ({ entry, name })))
  }

  beforeAll(() => {
    execFileSync(process.execPath, [
      'node_modules/typescript/bin/tsc',
      '-p',
      'tsconfig.build.json',
      '--emitDeclarationOnly',
      '--outDir',
      out,
    ])
  }, 60_000)

  it('have a doc comment on every export, and on every option and member of one', () => {
    const names = exported()
    expect(names.length).toBeGreaterThan(80)
    expect([...new Set(names.flatMap(({ entry, name }) => bare(entry, name)))]).toEqual([])
  })

  // `docs/api.md` is written by hand: an export that is added without a word there fails here.
  it('are all named in docs/api.md, as every function and constant is', () => {
    const api = readFileSync('docs/api.md', 'utf8')
    const names = exported()
    const named = (name: string) => new RegExp(`[\`<.]${name.replace('$', '\\$')}[\`(<> ]`).test(api)
    expect([...new Set(names.map(({ name }) => name))].filter((name) => !named(name))).toEqual([])
  })
})
