/**
 * torioki in Nuxt: `modules: ['torioki/nuxt']`. The app exports its client from `~/torioki`, and the
 * module gives each request on the server a client of its own, hands what it fetched to the browser,
 * and imports `query`, `action`, `stream` and `useClient` of `torioki/vue` by themselves.
 *
 * Experimental: not part of the promise of 1.0, so it may change in a minor version.
 */
import { addImports, addPluginTemplate, defineNuxtModule, resolvePath } from 'nuxt/kit'
import type { NuxtModule } from 'nuxt/schema'

/** The options of the module, under `torioki` in `nuxt.config`. Experimental. */
export interface ModuleOptions {
  /**
   * The file of the app whose default export is the client, and which may export `serverFetch`.
   * `~/torioki`.
   */
  client: string
  /**
   * The answer of a page that the server renders has the status of a query that was refused: a
   * status that is handed to the browser, such as `404`, as it is, and `503` for any other failure
   * but a `401`. `false`.
   */
  status: boolean
  /**
   * A cookie that the API sets for the visitor while a page is rendered, such as of a session that
   * it renews, is on the answer of the page, which is then `private, no-store`. Only of a call to the
   * site's own origin with the visitor's own cookie. `true`.
   */
  cookies: boolean
}

/** The module for `modules` of `nuxt.config`. Experimental. */
const torioki: NuxtModule<ModuleOptions> = defineNuxtModule<ModuleOptions>({
  meta: { name: 'torioki', configKey: 'torioki', compatibility: { nuxt: '>=4.0.0' } },
  defaults: { client: '~/torioki', status: false, cookies: true },
  async setup(options, nuxt) {
    // The package is built for the app's bundler: its imports of `nuxt/app` are of the app.
    nuxt.options.build.transpile.push('torioki')
    const client = await resolvePath(options.client)
    addPluginTemplate({
      filename: 'torioki.plugin.mjs',
      getContents: () =>
        `import * as given from ${JSON.stringify(client)}\n` +
        "import { toriokiPlugin } from 'torioki/nuxt/runtime'\n" +
        `export default toriokiPlugin(given, ${JSON.stringify({ status: options.status, cookies: options.cookies })})\n`,
    })
    addImports(['query', 'action', 'stream', 'useClient'].map((name) => ({ name, from: 'torioki/vue' })))
  },
})

export default torioki
