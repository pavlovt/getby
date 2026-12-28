import { svelte } from '@sveltejs/vite-plugin-svelte'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  // For `*.svelte.test.ts`: runes are compiled, and Svelte's client runtime runs, not the server's.
  plugins: [svelte()],
  resolve: { conditions: ['browser'] },
  test: {
    include: ['test/**/*.test.ts'],
    environment: './test/support/environment.ts',
    passWithNoTests: true,
  },
})
