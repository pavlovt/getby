/** The apps the browser tests run against. Every one serves the same pages, unless it names a test of its own. */
export interface App {
  port: number
  /** Starts the built app, in its folder. */
  command: string
  env?: Record<string, string>
  /** The HTML of the server has the data. */
  ssr?: boolean
  /** And the browser makes no request for it while it takes the page over. */
  hydrates?: boolean
  /** The answer of a page has the status of a query that the server was refused. */
  status?: boolean
  /** A test of its own, in place of `app.spec.ts` and `chat.spec.ts`. */
  spec?: string
  /** One more test, beside those. */
  also?: string
}

export const apps: Record<string, App> = {
  vanilla: { port: 4302, command: 'pnpm exec vite preview --port 4302 --strictPort' },
  // The dev server: only there does `StrictMode` run each render and effect twice.
  react: { port: 4303, command: 'pnpm exec vite --port 4303 --strictPort' },
  vue: { port: 4305, command: 'pnpm exec vite preview --port 4305 --strictPort' },
  live: { port: 4309, command: 'pnpm exec vite preview --port 4309 --strictPort', spec: 'live.spec.ts' },
  offline: {
    port: 4308,
    command: 'pnpm exec vite preview --port 4308 --strictPort',
    spec: 'offline.spec.ts',
  },
  nuxt: {
    port: 4306,
    command: 'node .output/server/index.mjs',
    ssr: true,
    hydrates: true,
    status: true,
  },
  angular: { port: 4307, command: 'node dist/server/server.mjs', ssr: true, hydrates: true, status: true },
  sveltekit: {
    port: 4301,
    command: 'node build',
    env: { ORIGIN: 'http://localhost:4301' },
    ssr: true,
    hydrates: true,
  },
  // `ORIGIN` is where the server reaches itself, for the client of a request.
  next: {
    port: 4304,
    command: 'pnpm exec next start --port 4304',
    env: { ORIGIN: 'http://localhost:4304', NEXT_TELEMETRY_DISABLED: '1' },
    ssr: true,
    hydrates: true,
    also: 'actions.spec.ts',
  },
}
