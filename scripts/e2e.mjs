// Builds the library, the API and the example apps, and runs the browser test against each.
// `node scripts/e2e.mjs` runs all of them, `node scripts/e2e.mjs sveltekit` one.
import { spawnSync } from 'node:child_process'
import { apps } from '../examples/shared/apps.ts'

const chosen = process.argv.slice(2)
const names = chosen.length ? chosen : Object.keys(apps)
if (names.some((name) => !(name in apps))) throw new Error(`The apps are: ${Object.keys(apps).join(', ')}`)

function run(args, env = {}) {
  // One string: a shell is needed to find pnpm on Windows. Nothing in it comes from outside.
  const result = spawnSync(['pnpm', ...args].join(' '), {
    stdio: 'inherit',
    shell: true,
    // No build of an app reports to its maker.
    env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1', ...env },
  })
  if (result.status !== 0) process.exit(result.status ?? 1)
}

run(['run', 'build'])
run(['--filter', 'example-api', 'run', 'build'])
for (const name of names) {
  run(['--filter', `example-${name}`, 'run', 'build'])
  run(['--filter', 'example-shared', 'exec', 'playwright', 'test'], { APP: name })
}
