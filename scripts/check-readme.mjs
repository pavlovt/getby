// Type-checks the `ts` samples of the README against the source. A `ts no-check` sample is left out.
import { execSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'

const dir = '.tmp/readme'
rmSync(dir, { recursive: true, force: true })
mkdirSync(dir, { recursive: true })

const readme = readFileSync('README.md', 'utf8').replaceAll('\r\n', '\n')
const samples = [...readme.matchAll(/^```ts\n([\s\S]*?)^```$/gm)].map((match) => match[1])
if (samples.length === 0) throw new Error('No samples found in README.md')

/** What a sample uses without declaring it. */
const context = {
  api: "import('torioki').Client",
  createClient: "typeof import('torioki').createClient",
  token: '() => Promise<string>',
  userToken: 'string',
  userId: 'string',
  serviceKey: 'string',
  redis: "Parameters<typeof import('hinojs/cache').redisStore>[0]",
  manifest: "import('hinojs/client').ClientManifest",
  $state: '<T>(value: T) => T',
}
const types = `type User = { id: number; name: string }
type Todo = { id: number; title: string }
type Api = Record<string, never>
`

samples.forEach((sample, index) => {
  const declared = Object.entries(context)
    .filter(([name]) => new RegExp(`(?<![.\\w$])${name.replace('$', '\\$')}(?![\\w$])`).test(sample))
    .filter(([name]) => !new RegExp(`(const|let|import\\s*\\{[^}]*)\\s*\\b${name}\\b`).test(sample))
    .map(([name, type]) => `declare const ${name}: ${type}`)
    .join('\n')
  writeFileSync(`${dir}/sample${index}.ts`, `${sample}\n${types}${declared}\nexport {}\n`)
})

writeFileSync(
  `${dir}/tsconfig.json`,
  JSON.stringify({
    extends: '../../tsconfig.json',
    compilerOptions: {
      paths: { torioki: ['../../src/index.ts'], 'torioki/svelte': ['../../src/svelte.ts'] },
    },
    include: ['*.ts'],
  }),
)
execSync(`pnpm exec tsc -p ${dir}/tsconfig.json`, { stdio: 'inherit' })
console.log(`${samples.length} samples of README.md type-check.`)
