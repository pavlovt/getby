// Runs the tests of an entry with the lowest version that its peer range in package.json allows.
//
// `node scripts/floors.mjs react --dir=C:/some/folder` runs one, and more names run more. Without a name
// it runs all of them. It works in a copy in `--dir` (in CI: RUNNER_TEMP), which it deletes at the end,
// so package.json and the lockfile of the repository stay as they are.
import { spawnSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))

/** `>=5.7` allows 5.7.0 as its lowest. */
function floor(peer) {
  const [, version] = /^>=(\d+(?:\.\d+){0,2})$/.exec(manifest.peerDependencies[peer]) ?? []
  if (!version) throw new Error(`The peer range of ${peer} is not ">=" and a version`)
  return [...version.split('.'), '0', '0'].slice(0, 3).join('.')
}

/**
 * For each framework: what is installed in place of the newest, the tests that run, and the entries whose
 * types are checked. The tests of Next.js and Nuxt mock the framework, so only the types say
 * that it has what the entry imports.
 */
const frameworks = {
  react: () => ({
    install: {
      react: floor('react'),
      'react-dom': floor('react'),
      'react-test-renderer': floor('react'),
      '@types/react': floor('react'),
      '@types/react-dom': floor('react'),
      '@types/react-test-renderer': floor('react'),
    },
    tests: ['react.test.ts', 'react-server.test.ts'],
    entries: ['react.ts'],
  }),
  vue: () => ({
    install: { vue: floor('vue') },
    tests: ['vue.test.ts', 'review-status.test.ts'],
    entries: ['vue.ts'],
  }),
  svelte: () => ({
    install: { svelte: floor('svelte') },
    tests: ['svelte.svelte.test.ts', 'sveltekit.test.ts', 'sveltekit-page.test.ts'],
    entries: ['svelte.ts', 'sveltekit.ts'],
  }),
  next: () => ({
    // The entry needs `cache()` of React 19.
    install: {
      next: floor('next'),
      react: '19.0.0',
      'react-dom': '19.0.0',
      'react-test-renderer': '19.0.0',
    },
    tests: ['next.test.ts', 'next-drops.test.ts'],
    entries: ['next.ts', 'next-client.ts'],
  }),
  nuxt: () => ({
    install: { nuxt: floor('nuxt') },
    tests: ['nuxt.test.ts'],
    entries: ['nuxt.ts', 'nuxt-runtime.ts'],
  }),
  angular: () => ({
    install: Object.fromEntries(
      ['common', 'compiler', 'core', 'platform-browser', 'platform-server'].map((name) => [
        `@angular/${name}`,
        floor('@angular/core'),
      ]),
    ),
    tests: ['angular.test.ts', 'angular-server.test.ts'],
    entries: ['angular.ts'],
  }),
  // All four have one version, and the plugin that compiles the rune files of the tests goes with them.
  're-runes': () => ({
    install: Object.fromEntries(
      ['angular', 'core', 'react', 'vue', 'transform'].map((name) => [
        `@re-runes/${name}`,
        floor(name === 'transform' ? '@re-runes/core' : `@re-runes/${name}`),
      ]),
    ),
    tests: ['re-runes', 're-runes.test.ts'],
    entries: ['re-runes/index.ts', 're-runes/react.ts', 're-runes/vue.ts', 're-runes/angular.ts'],
  }),
}

const args = process.argv.slice(2)
const dir = args.find((arg) => arg.startsWith('--dir='))?.slice(6) || process.env.RUNNER_TEMP
const asked = args.filter((arg) => !arg.startsWith('--'))
const unknown = asked.filter((name) => !Object.hasOwn(frameworks, name))
if (!dir || unknown.length) {
  console.error(
    unknown.length
      ? `Not known: ${unknown.join(', ')}. There is ${Object.keys(frameworks).join(', ')}.`
      : 'Say where the copy goes, outside the repository: --dir=<folder>',
  )
  process.exit(1)
}

function run(command, cwd) {
  console.log(`> ${command}`)
  // In a shell, as pnpm is a .cmd file on Windows.
  return spawnSync(command, { cwd, stdio: 'inherit', shell: true }).status === 0
}

function check(name) {
  const { install, tests, entries } = frameworks[name]()
  const copy = mkdtempSync(join(resolve(dir), `getby-floor-${name}-`))
  try {
    for (const path of [
      'src',
      'test',
      'pnpm-lock.yaml',
      'pnpm-workspace.yaml',
      'tsconfig.json',
      'vitest.config.ts',
    ])
      cpSync(join(root, path), join(copy, path), { recursive: true })
    const devDependencies = { ...manifest.devDependencies, ...install }
    writeFileSync(join(copy, 'package.json'), JSON.stringify({ ...manifest, devDependencies }, null, 2))
    writeFileSync(
      join(copy, 'tsconfig.floor.json'),
      JSON.stringify({
        extends: './tsconfig.json',
        compilerOptions: { noEmit: true },
        include: entries.map((entry) => `src/${entry}`),
      }),
    )
    // The lockfile goes along, so everything else has the version that `pnpm test` runs with.
    if (!run('pnpm install --no-frozen-lockfile', copy)) return false
    for (const [dependency, version] of Object.entries(install)) {
      const path = join(copy, 'node_modules', dependency, 'package.json')
      const installed = JSON.parse(readFileSync(path, 'utf8')).version
      console.log(`${dependency} ${installed}`)
      if (installed !== version) throw new Error(`${dependency} ${version} was asked for`)
    }
    const passed = run(`pnpm exec vitest run ${tests.map((test) => `test/${test}`).join(' ')}`, copy)
    return run('pnpm exec tsc -p tsconfig.floor.json', copy) && passed
  } finally {
    rmSync(copy, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
}

const failed = (asked.length ? asked : Object.keys(frameworks)).filter((name) => !check(name))
if (failed.length) {
  console.error(`Failed at the lowest version: ${failed.join(', ')}`)
  process.exit(1)
}
