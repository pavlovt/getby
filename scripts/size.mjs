// The sizes of the entries, as the README lists them: each bundled with what it imports of getby,
// minified and gzipped. The frameworks are not counted, they are the app's.
//
//   node scripts/size.mjs          writes the table into README.md
//   node scripts/size.mjs --check  fails if a size in README.md is off by more than 5%, or if an app of
//                                  `limits` has more of getby in it than its limit
import { readFileSync, writeFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { build } from 'esbuild'

const entries = [
  'index',
  'reactive',
  'browser',
  'svelte',
  're-runes/index',
  're-runes/react',
  're-runes/vue',
  're-runes/angular',
  'sveltekit',
  'react',
  'vue',
  'angular',
  'next',
  'next-client',
  'nuxt-runtime',
  'openapi',
]

/**
 * What an app has of getby when it imports no more than this, in bytes, and the most it may be: the
 * size of 2026-12-30 and a little. A feature that needs more raises the number in its own commit, so that
 * the growth is a decision. Raised on 2027-01-01 for the bugs found in three ports: a time limit without
 * `AbortSignal.any`, the parsed body of a failed download, one request at a tick, and `throw` of an action.
 * Then for `api.set` with a drop right after it, which a query on screen has to show first.
 * Then for three features: a `POST` that is cached where there is no SHA-256, lists in `tags`, and
 * `refetchOnReconnect`.
 * Raised on 2027-01-02 for 0.33.0: writes that wait while offline and go in order, `update` of a write with
 * the drops it spares, `finish`, `writeQuery`, and the fixes of nine bugs that the ports found.
 * Then for 0.34.1: a path is one name however its characters are written, so that a drop finds it.
 * Raised on 2027-01-02 to leave about 3% of room above the sizes of that day, so that a small feature or a
 * fix fits and does not fail CI over a few bytes.
 */
const limits = [
  {
    name: 'an app with a client',
    code: `import { createClient } from './src/index.ts'
      export const api = createClient({ baseURL: '/api' })`,
    // The client alone. It was 19,315 bytes, so 585 bytes (3%) are free.
    limit: 19_900,
  },
  {
    name: 'an app with a client, the provider of React and `useQuery`',
    code: `import { createClient } from './src/index.ts'
      import { GetbyProvider, useQuery } from './src/react.ts'
      export const api = createClient({ baseURL: '/api' })
      export { GetbyProvider, useQuery }`,
    // What an app of React has with one query. It was 25,323 bytes, so 777 bytes (3%) are free.
    limit: 26_100,
  },
]

async function bytesOf(input, platform = 'neutral') {
  const result = await build({
    ...input,
    bundle: true,
    minify: true,
    format: 'esm',
    platform,
    external: [
      'svelte',
      'svelte/*',
      'vue',
      'react',
      'react-dom',
      'next',
      'next/*',
      'nuxt/*',
      '@angular/*',
      '@re-runes/*',
      'node:*',
    ],
    write: false,
    logLevel: 'silent',
  })
  return gzipSync(result.outputFiles[0].contents, { level: 9 }).length
}

async function sizeOf(entry) {
  const platform = entry === 'openapi' ? 'node' : 'neutral'
  return Math.round((await bytesOf({ entryPoints: [`src/${entry}.ts`] }, platform)) / 100) / 10
}

const name = (entry) =>
  entry === 'index'
    ? 'getby.js'
    : `getby.js/${entry.replace(/-(runtime|client)$/, '/$1').replace(/\/index$/, '')}`
const sizes = await Promise.all(entries.map(async (entry) => [name(entry), await sizeOf(entry)]))

const readme = readFileSync('README.md', 'utf8').replaceAll('\r\n', '\n')
const block = /<!-- sizes -->\n([\s\S]*?)<!-- \/sizes -->/
const written = block.exec(readme)?.[1]
if (written === undefined) throw new Error('README.md has no <!-- sizes --> block')

if (process.argv.includes('--check')) {
  for (const { name, code, limit } of limits) {
    const bytes = await bytesOf({ stdin: { contents: code, resolveDir: '.', loader: 'ts' } })
    console.log(`${name}: ${bytes} bytes of at most ${limit}`)
    if (bytes > limit) {
      console.error(
        'That is too much. Take something out, or raise the limit in scripts/size.mjs and say why.',
      )
      process.exitCode = 1
    }
  }
  const off = sizes.filter(([entry, size]) => {
    const said = Number(new RegExp(`\\| \`${entry}\` \\| ([\\d.]+) kB`).exec(written)?.[1])
    return !(Math.abs(said - size) <= size * 0.05)
  })
  if (off.length) {
    console.error(`README.md says another size. Run \`node scripts/size.mjs\`.\n${off.join('\n')}`)
    process.exit(1)
  }
} else {
  const table = `| Entry | Minified and gzipped |\n|---|---|\n${sizes.map(([entry, size]) => `| \`${entry}\` | ${size} kB |`).join('\n')}\n`
  writeFileSync(
    'README.md',
    readme.replace(block, () => `<!-- sizes -->\n${table}<!-- /sizes -->`),
  )
}
