/**
 * getby in Nuxt: `modules: ['getby.js/nuxt']`. The app exports its client from `~/getby`, and the
 * module gives each request on the server a client of its own, hands what it fetched to the browser,
 * and imports `query`, `action`, `stream` and `useClient` of `getby.js/vue` by themselves.
 */
import { addImports, addPluginTemplate, defineNuxtModule, resolvePath } from 'nuxt/kit'
import type { NuxtModule } from 'nuxt/schema'

/** The options of the module, under `getby` in `nuxt.config`. */
export interface ModuleOptions {
  /**
   * The file of the app whose default export is the client, and which may export `serverFetch`.
   * `~/getby`.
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
  /**
   * The address at which the server reaches the site itself, such as `http://localhost:3000`, in place
   * of what the request says, which is the visitor's word. A path of the client is resolved against
   * it, the visitor's cookie goes to it and nowhere else, and without a `serverFetch` the calls to it
   * go over the network. It is fixed when the app is built: for one of the environment of the server,
   * export `serverOrigin` from the file of the client. None.
   */
  origin?: string | undefined
}

/** The module for `modules` of `nuxt.config`. */
const getby: NuxtModule<ModuleOptions> = defineNuxtModule<ModuleOptions>({
  meta: { name: 'getby', configKey: 'getby', compatibility: { nuxt: '>=4.0.0' } },
  defaults: { client: '~/getby', status: false, cookies: true },
  async setup(options, nuxt) {
    // The package is built for the app's bundler: its imports of `nuxt/app` are of the app.
    nuxt.options.build.transpile.push('getby.js')
    const client = await resolvePath(options.client)
    const passed = JSON.stringify({ status: options.status, cookies: options.cookies })
    // Only in the build of the server: the address of an API behind the proxy is not the browser's to know.
    const given = options.origin
      ? `{ ...${passed}, origin: import.meta.server ? ${JSON.stringify(options.origin)} : undefined }`
      : passed
    addPluginTemplate({
      filename: 'getby.plugin.mjs',
      getContents: () =>
        `import * as given from ${JSON.stringify(client)}\n` +
        "import { getbyPlugin } from 'getby.js/nuxt/runtime'\n" +
        `export default getbyPlugin(given, ${given})\n`,
    })
    addImports(['query', 'action', 'stream', 'useClient'].map((name) => ({ name, from: 'getby.js/vue' })))
  },
})

export default getby
