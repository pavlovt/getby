export default defineNuxtConfig({
  compatibilityDate: '2026-12-01',
  // `torioki/nuxt` takes the client from `app/torioki.ts`.
  modules: ['torioki/nuxt'],
  devtools: { enabled: false },
  telemetry: false,
})
