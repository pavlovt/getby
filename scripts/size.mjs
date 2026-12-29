// The sizes of the entries, as the README lists them: each bundled with what it imports of torioki,
// minified and gzipped. The frameworks are not counted, they are the app's.
//
//   node scripts/size.mjs          writes the table into README.md
//   node scripts/size.mjs --check  fails if a size in README.md is off by more than 5%
import { readFileSync, writeFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { build } from 'esbuild'

const entries = [
  'index',
  'reactive',
  'browser',
  'svelte',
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

async function sizeOf(entry) {
  const result = await build({
    entryPoints: [`src/${entry}.ts`],
    bundle: true,
    minify: true,
    format: 'esm',
    platform: entry === 'openapi' ? 'node' : 'neutral',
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
  return Math.round(gzipSync(result.outputFiles[0].contents, { level: 9 }).length / 100) / 10
}

const name = (entry) =>
  entry === 'index' ? 'torioki' : `torioki/${entry.replace(/-(runtime|client)$/, '/$1')}`
const sizes = await Promise.all(entries.map(async (entry) => [name(entry), await sizeOf(entry)]))

const readme = readFileSync('README.md', 'utf8').replaceAll('\r\n', '\n')
const block = /<!-- sizes -->\n([\s\S]*?)<!-- \/sizes -->/
const written = block.exec(readme)?.[1]
if (written === undefined) throw new Error('README.md has no <!-- sizes --> block')

if (process.argv.includes('--check')) {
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
