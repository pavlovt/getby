// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('the files for coding assistants', () => {
  it('llms.txt is what the docs make', () => {
    expect(() =>
      execFileSync(process.execPath, ['scripts/llms.mjs', '--check'], { stdio: 'pipe' }),
    ).not.toThrow()
  })

  it('the examples are linked at the tag of this version', () => {
    const { version } = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string }
    const tags = [...readFileSync('docs/examples.md', 'utf8').matchAll(/\/tree\/([^/)]+)\//g)]
    expect(tags.length).toBeGreaterThan(0)
    expect(new Set(tags.map((found) => found[1]))).toEqual(new Set([`v${version}`]))
  })
})
