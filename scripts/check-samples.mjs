// Type-checks the `ts` and `tsx` samples of the README and of docs/ against the source. A `ts no-check`
// sample is left out. A `ts wrong` sample has to fail, with each error that its `// error:` comments quote.
import { execSync } from 'node:child_process'
import { copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { pathsSource } from '../src/openapi.ts'

const dir = '.tmp/samples'
rmSync(dir, { recursive: true, force: true })
mkdirSync(dir, { recursive: true })
// The samples of an OpenAPI client use the types of the example's document.
copyFileSync('examples/openapi/schema.d.ts', `${dir}/schema.d.ts`)
// And the paths that the OpenAPI page shows, as `torioki paths` writes them.
const shown = ['sign-in', 'me', 'todos', 'todos/{id}', 'todos/{id}/comments', 'users/{userId}/avatar']
writeFileSync(
  `${dir}/api-paths.ts`,
  pathsSource({ paths: Object.fromEntries(shown.map((path) => [`/api/${path}`, {}])) }),
)

// And the file in which an app with re-runes names its client once, which a rune file imports.
writeFileSync(
  `${dir}/api.ts`,
  `import { createClient } from 'getby.js'
import { bind } from 'getby.js/re-runes/react'
export const api = createClient({ baseURL: '/api' })
export const { query, action, stream } = bind(api)
`,
)

const files = [
  'README.md',
  ...readdirSync('docs')
    .filter((name) => name.endsWith('.md'))
    .map((name) => `docs/${name}`),
]
const samples = files.flatMap((file) =>
  [
    ...readFileSync(file, 'utf8')
      .replaceAll('\r\n', '\n')
      .matchAll(/^```(tsx?)( wrong)?(?: file=\S+)?\n([\s\S]*?)^```$/gm),
  ].map((match, index) => ({
    name: `${file.replace(/\W+/g, '-')}-${index + 1}.${match[1]}`,
    wrong: Boolean(match[2]),
    code: match[3],
    file,
  })),
)
if (samples.length === 0) throw new Error('No samples found')

/** What a sample uses without declaring it. */
const context = {
  api: "import('getby.js').Client",
  createClient: "typeof import('getby.js').createClient",
  token: '() => Promise<string>',
  userToken: 'string',
  userId: 'string',
  serviceKey: 'string',
  redis: "Parameters<typeof import('hinojs/cache').redisStore>[0]",
  manifest: "import('hinojs/client').ClientManifest",
  typed: "import('openapi-fetch').Client<import('./schema.d.ts').paths>",
  query: "typeof import('getby.js/svelte').query",
  useQuery: "typeof import('getby.js/react').useQuery",
  selected: '{ id: number | null }',
  answers: "import('getby.js').Dehydrated",
  todos: "import('getby.js/svelte').Query<Todo[]>",
  id: 'number',
  $state: '<T>(value: T) => T',
  serverApi: "() => import('getby.js').Client",
  Providers: "(props: { children: import('react').ReactNode }) => import('react').ReactNode",
  TodoList: '() => null',
  add: '(state: object, form: FormData) => Promise<object>',
  apiPaths: "typeof import('./api-paths.ts').apiPaths",
}
/** On the OpenAPI page the client knows its API, except where a sample makes its own. */
const known = { ...context, api: "import('getby.js').TypedClient<import('./schema.d.ts').paths>" }
/** The types a sample uses without declaring them. One that it declares itself is left out. */
const types = {
  User: '{ id: number; name: string }',
  Todo: '{ id: number; title: string; done: boolean }',
  Job: '{ status: string }',
  Api: 'Record<string, never>',
}

const wrongDir = `${dir}/wrong`
mkdirSync(wrongDir, { recursive: true })

samples.forEach(({ name: file, code: sample, file: page, wrong }) => {
  const declared = Object.entries(page === 'docs/openapi.md' ? known : context)
    .filter(([name]) => new RegExp(`(?<![.\\w$])${name.replace('$', '\\$')}(?![\\w$])`).test(sample))
    .filter(([name]) => {
      // Not `\b`, which there is none of before the `$` of `$state`.
      const own = `(?<![\\w$])${name.replace('$', '\\$')}(?![\\w$])`
      return !new RegExp(`(const|let|function|(?:import|const|let)\\s*\\{[^}]*)\\s*${own}`).test(sample)
    })
    .map(([name, type]) => `declare const ${name}: ${type}`)
    .join('\n')
  const named = Object.entries(types)
    .filter(([name]) => !new RegExp(`\\btype ${name}\\b`).test(sample))
    .map(([name, type]) => `type ${name} = ${type}\n`)
    .join('')
  writeFileSync(`${wrong ? wrongDir : dir}/${file}`, `${sample}\n${named}${declared}\nexport {}\n`)
})

/** The entries whose file in src/ has another name. */
const renamed = { 'next/client': 'next-client', 'nuxt/runtime': 'nuxt-runtime', 're-runes': 're-runes/index' }

/** The settings of a folder of samples, `up` folders below the root. */
const settings = (up, include) =>
  JSON.stringify({
    extends: `${up}tsconfig.json`,
    compilerOptions: {
      jsx: 'react-jsx',
      // A sample imports a file of its app as it is named there: `./api.ts`.
      allowImportingTsExtensions: true,
      noEmit: true,
      paths: Object.fromEntries(
        [
          '',
          'angular',
          'browser',
          'next',
          'next/client',
          'nuxt',
          'nuxt/runtime',
          'openapi',
          're-runes',
          're-runes/angular',
          're-runes/react',
          're-runes/vue',
          'react',
          'reactive',
          'svelte',
          'sveltekit',
          'vue',
        ].map((entry) => [
          entry ? `getby.js/${entry}` : 'getby.js',
          [`${up}src/${renamed[entry] ?? (entry || 'index')}.ts`],
        ]),
      ),
    },
    include,
  })

writeFileSync(`${dir}/tsconfig.json`, settings('../../', ['*.ts', '*.tsx']))
execSync(`pnpm exec tsc -p ${dir}/tsconfig.json`, { stdio: 'inherit' })

// The samples of habit: each has to fail, and with the errors it quotes.
const wrong = samples.filter((sample) => sample.wrong)
if (wrong.length) {
  // The types of the other samples are declarations these may need, as of `schema.d.ts`.
  writeFileSync(`${wrongDir}/tsconfig.json`, settings('../../../', ['*.ts', '*.tsx']))
  let output = ''
  try {
    execSync(`pnpm exec tsc -p ${wrongDir}/tsconfig.json --pretty false`, { encoding: 'utf8' })
  } catch (error) {
    output = String(error.stdout)
  }
  const errors = output.split(/\r?\n/)
  const unmet = wrong.flatMap(({ name, code }) => {
    const found = errors.filter((line) => line.includes(`/${name}(`) || line.startsWith(`${name}(`))
    const quoted = [...code.matchAll(/\/\/ error: (.+)$/gm)].map((match) => match[1].trim())
    if (quoted.length === 0) return [`${name}: quotes no error`]
    return quoted
      .filter((text) => !found.some((line) => line.includes(text)))
      .map((text) => `${name}: no error "${text}" among:\n${found.join('\n') || '  none'}`)
  })
  if (unmet.length) throw new Error(`Wrong samples that do not fail as they say:\n${unmet.join('\n')}`)
}
console.log(
  `${samples.length - wrong.length} samples of README.md and docs/ type-check, and ${wrong.length} wrong ones fail as they say.`,
)
