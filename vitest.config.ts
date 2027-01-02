import reRunesReact from '@re-runes/react/vite'
import { transform } from '@re-runes/transform'
import reRunesVue from '@re-runes/vue/vite'
import { svelte } from '@sveltejs/vite-plugin-svelte'
import { decorators } from 'hinojs/vite'
import { defineConfig } from 'vitest/config'

/** What the builder of `@re-runes/angular` does to a file, which has no plugin for Vite. */
const reRunesAngular = {
  name: 're-runes:angular',
  enforce: 'pre' as const,
  transform: (code: string, id: string) =>
    id.endsWith('.ts') && !id.includes('node_modules') && code.includes('@re-runes/angular')
      ? transform(code, id, {
          target: {
            package: '@re-runes/angular',
            runtime: '@re-runes/angular/internal',
            framework: 'Angular',
            tracking: true,
            moduleMarkers: true,
          },
        })
      : null,
}

/** The tests of `getby.js/re-runes/*`: each framework compiles its rune files in its own way. */
const reRunes = Object.entries({
  react: [reRunesReact()],
  vue: [reRunesVue()],
  angular: [reRunesAngular],
}).map(([framework, plugins]) => ({
  extends: true as const,
  plugins,
  test: { name: `re-runes/${framework}`, include: [`test/re-runes/${framework}/*.test.ts`] },
}))

export default defineConfig({
  resolve: { conditions: ['browser'] },
  test: {
    environment: './test/support/environment.ts',
    passWithNoTests: true,
    projects: [
      {
        extends: true,
        // For `*.svelte.test.ts`: runes are compiled, and Svelte's client runtime runs, not the
        // server's. The second compiles the decorators of the small Hino API in `test/hino`.
        plugins: [svelte(), decorators({ include: /[\\/]test[\\/]hino[\\/].*\.ts$/ })],
        test: {
          name: 'getby.js',
          include: ['test/**/*.test.ts'],
          exclude: ['test/re-runes/**'],
        },
      },
      ...reRunes,
    ],
    // Of `pnpm coverage`, which CI runs. A little below what is covered, as some races do not run every time.
    // Branches: 95.7% were covered on 2027-01-02, so 95 leaves 0.7 points: a small feature, or a race that
    // does not run, does not fail CI.
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      reporter: ['text'],
      thresholds: { statements: 97.5, branches: 95, functions: 97.5, lines: 99 },
    },
  },
})
