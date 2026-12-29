// Builds the library, the API and the example apps, and runs the browser test against each.
// `node scripts/e2e.mjs` runs all of them, `node scripts/e2e.mjs sveltekit` one. A flag is for Playwright:
// `node scripts/e2e.mjs next --project=chromium` runs in one browser.
import { spawnSync } from 'node:child_process'
import { apps } from '../examples/shared/apps.ts'

const flags = process.argv.slice(2).filter((one) => one.startsWith('-'))
const chosen = process.argv.slice(2).filter((one) => !one.startsWith('-'))
// They go into a command line: only what names a project of the config.
if (flags.some((flag) => !/^--project=(chromium|firefox|webkit)$/.test(flag))) {
  throw new Error('The flags are: --project=chromium, --project=firefox, --project=webkit')
}
const names = chosen.length ? chosen : Object.keys(apps)
if (names.some((name) => !(name in apps))) throw new Error(`The apps are: ${Object.keys(apps).join(', ')}`)

function run(args, env = {}) {
  // One string: a shell is needed to find pnpm on Windows. Nothing in it comes from outside.
  const result = spawnSync(['pnpm', ...args].join(' '), {
    stdio: 'inherit',
    shell: true,
    // No build of an app reports to its maker.
    env: {
      ...process.env,
      NEXT_TELEMETRY_DISABLED: '1',
      NUXT_TELEMETRY_DISABLED: '1',
      NG_CLI_ANALYTICS: 'false',
      ...env,
    },
  })
  if (result.status !== 0) process.exit(result.status ?? 1)
}

run(['run', 'build'])
run(['--filter', 'example-api', 'run', 'build'])
for (const name of names) {
  run(['--filter', `example-${name}`, 'run', 'build'])
  run(['--filter', 'example-shared', 'exec', 'playwright', 'test', ...flags], { APP: name })
}
