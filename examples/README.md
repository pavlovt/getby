# Examples

Each runs against the built package, without an account, a key or the network. Build first:

```sh
pnpm install
pnpm build
pnpm --filter example-api build
```

| Folder | Shows | Run |
|---|---|---|
| [`api`](api) | The Hino API that the apps call | |
| [`node`](node) | Small scripts: calls, errors, the cache, dropping, hooks, retries, signing in again, files, a shared cache on a server, stores | `pnpm --filter example-node test` |
| [`hino`](hino) | Hino's typed client with getby under it | `pnpm --filter example-hino test` |
| [`openapi`](openapi) | A client that knows its API from an OpenAPI document, the paths that `getby paths` writes, and openapi-fetch with getby under it | `pnpm --filter example-openapi test` |
| [`workers`](workers) | A client shared between requests on Cloudflare Workers | `pnpm --filter example-workers test` |
| [`ai`](ai) | A model that is made up, calls to it and its streams, the SDKs over getby, the tools of an agent, and the routes of a server | `pnpm --filter example-ai test` |
| [`re-runes`](re-runes) | One rune file for React, Vue and Angular with `getby.js/re-runes/*`, a component of each, mounted on a page of jsdom | `pnpm --filter example-re-runes test` |
| [`vanilla`](vanilla) | `getby.js/reactive` with no framework: pages drawn by hand | `pnpm e2e vanilla` |
| [`react`](react) | `getby.js/react` in a Vite app, in `StrictMode`; the test runs against the dev server, where React runs each render and effect twice | `pnpm e2e react` |
| [`vue`](vue) | `getby.js/vue` in a Vite app, with components in `.vue` files | `pnpm e2e vue` |
| [`nuxt`](nuxt) | Nuxt with server rendering: the `getby.js/nuxt` module | `pnpm e2e nuxt` |
| [`angular`](angular) | Angular with server rendering: `getby.js/angular` | `pnpm e2e angular` |
| [`live`](live) | An event stream read as it comes, and a list that follows changes made elsewhere | `pnpm e2e live` |
| [`offline`](offline) | The browser store, and events between tabs: `getby.js/browser` | `pnpm e2e offline` |
| [`next`](next) | Next.js with server rendering: Server Components fetch with `getby.js/next`, Client Components read with `getby.js/react` | `pnpm e2e next` |
| [`sveltekit`](sveltekit) | SvelteKit with server rendering | `pnpm e2e sveltekit` |

The apps serve the same pages and pass the same browser test, in [`shared`](shared).
The tests run in Chromium, Firefox and WebKit. Get them once:
`pnpm --filter example-shared exec playwright install chromium firefox webkit`. One browser only:
`pnpm e2e react --project=chromium`.
