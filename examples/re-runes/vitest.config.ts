import reRunesReact from '@re-runes/react/vite'
import { transform } from '@re-runes/transform'
import reRunesVue from '@re-runes/vue/vite'
import { defineConfig } from 'vitest/config'

/** What the builder of `@re-runes/angular` does to a file: an Angular app sets that in angular.json. */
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

/** A project for each framework: each compiles its rune files in its own way. */
export default defineConfig({
  test: {
    projects: Object.entries({
      react: [reRunesReact()],
      vue: [reRunesVue()],
      angular: [reRunesAngular],
    }).map(([name, plugins]) => ({
      plugins,
      test: { name, include: ['app.test.ts'], environment: 'jsdom', env: { FRAMEWORK: name } },
    })),
  },
})
