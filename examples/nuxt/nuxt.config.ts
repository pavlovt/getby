export default defineNuxtConfig({
  compatibilityDate: '2026-12-01',
  // `getby.js/nuxt` takes the client from `app/getby.ts`.
  modules: ['getby.js/nuxt'],
  // The answer of a page has the status of a query that was refused: 404 for a todo that is not there.
  getby: { status: true },
  devtools: { enabled: false },
  telemetry: false,
})
