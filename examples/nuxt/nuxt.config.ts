export default defineNuxtConfig({
  compatibilityDate: '2026-12-01',
  // `torioki/nuxt` takes the client from `app/torioki.ts`.
  modules: ['getby.js/nuxt'],
  // The answer of a page has the status of a query that was refused: 404 for a todo that is not there.
  torioki: { status: true },
  devtools: { enabled: false },
  telemetry: false,
})
