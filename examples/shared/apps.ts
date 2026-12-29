/** The apps the browser test runs against. Every one serves the same pages. */
export interface App {
  port: number
  /** Starts the built app, in its folder. */
  command: string
  env?: Record<string, string>
  /** The HTML of the server has the data. */
  ssr?: boolean
  /** And the browser makes no request for it while it takes the page over. */
  hydrates?: boolean
}

export const apps: Record<string, App> = {
  vanilla: { port: 4302, command: 'pnpm exec vite preview --port 4302 --strictPort' },
  // The dev server: only there does `StrictMode` run each render and effect twice.
  react: { port: 4303, command: 'pnpm exec vite --port 4303 --strictPort' },
  vue: { port: 4305, command: 'pnpm exec vite preview --port 4305 --strictPort' },
  nuxt: {
    port: 4306,
    command: 'node .output/server/index.mjs',
    ssr: true,
    hydrates: true,
  },
  angular: { port: 4307, command: 'node dist/server/server.mjs', ssr: true, hydrates: true },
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
  },
}
