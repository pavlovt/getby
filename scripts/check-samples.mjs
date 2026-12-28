// Type-checks the `ts` and `tsx` samples of the README and of docs/ against the source. A `ts no-check`
// sample is left out.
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
      .matchAll(/^```(tsx?)(?: file=\S+)?\n([\s\S]*?)^```$/gm),
  ].map((match, index) => ({
    name: `${file.replace(/\W+/g, '-')}-${index + 1}.${match[1]}`,
    code: match[2],
    file,
  })),
)
if (samples.length === 0) throw new Error('No samples found')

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
  typed: "import('openapi-fetch').Client<import('./schema.d.ts').paths>",
  query: "typeof import('torioki/svelte').query",
  useQuery: "typeof import('torioki/react').useQuery",
  selected: '{ id: number | null }',
  answers: "import('torioki').Dehydrated",
  todos: "import('torioki/svelte').Query<Todo[]>",
  id: 'number',
  $state: '<T>(value: T) => T',
  serverApi: "() => import('torioki').Client",
  Providers: "(props: { children: import('react').ReactNode }) => import('react').ReactNode",
  TodoList: '() => null',
  apiPaths: "typeof import('./api-paths.ts').apiPaths",
}
/** On the OpenAPI page the client knows its API, except where a sample makes its own. */
const known = { ...context, api: "import('torioki').TypedClient<import('./schema.d.ts').paths>" }
/** The types a sample uses without declaring them. One that it declares itself is left out. */
const types = {
  User: '{ id: number; name: string }',
  Todo: '{ id: number; title: string; done: boolean }',
  Job: '{ status: string }',
  Api: 'Record<string, never>',
}

samples.forEach(({ name: file, code: sample, file: page }) => {
  const declared = Object.entries(page === 'docs/openapi.md' ? known : context)
    .filter(([name]) => new RegExp(`(?<![.\\w$])${name.replace('$', '\\$')}(?![\\w$])`).test(sample))
    .filter(([name]) => !new RegExp(`(const|let|function|import\\s*\\{[^}]*)\\s*\\b${name}\\b`).test(sample))
    .map(([name, type]) => `declare const ${name}: ${type}`)
    .join('\n')
  const named = Object.entries(types)
    .filter(([name]) => !new RegExp(`\\btype ${name}\\b`).test(sample))
    .map(([name, type]) => `type ${name} = ${type}\n`)
    .join('')
  writeFileSync(`${dir}/${file}`, `${sample}\n${named}${declared}\nexport {}\n`)
})

writeFileSync(
  `${dir}/tsconfig.json`,
  JSON.stringify({
    extends: '../../tsconfig.json',
    compilerOptions: {
      jsx: 'react-jsx',
      paths: {
        torioki: ['../../src/index.ts'],
        'torioki/next': ['../../src/next.ts'],
        'torioki/openapi': ['../../src/openapi.ts'],
        'torioki/react': ['../../src/react.ts'],
        'torioki/reactive': ['../../src/reactive.ts'],
        'torioki/svelte': ['../../src/svelte.ts'],
        'torioki/sveltekit': ['../../src/sveltekit.ts'],
      },
    },
    include: ['*.ts', '*.tsx'],
  }),
)
execSync(`pnpm exec tsc -p ${dir}/tsconfig.json`, { stdio: 'inherit' })
console.log(`${samples.length} samples of README.md and docs/ type-check.`)
