import { svelte } from '@sveltejs/vite-plugin-svelte'
import { decorators } from 'hinojs/vite'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  // For `*.svelte.test.ts`: runes are compiled, and Svelte's client runtime runs, not the server's.
  // The second compiles the decorators of the small Hino API in `test/hino`.
  plugins: [svelte(), decorators({ include: /[\\/]test[\\/]hino[\\/].*\.ts$/ })],
  resolve: { conditions: ['browser'] },
  test: {
    include: ['test/**/*.test.ts'],
    environment: './test/support/environment.ts',
    passWithNoTests: true,
    // Of `pnpm coverage`, which CI runs. A little below what is covered, as some races do not run every time.
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      reporter: ['text'],
      thresholds: { statements: 97.5, branches: 95.5, functions: 97.5, lines: 99 },
    },
  },
})
