import { mergeApplicationConfig } from '@angular/core'
import { type BootstrapContext, bootstrapApplication } from '@angular/platform-browser'
import { provideServerRendering } from '@angular/platform-server'
import { provideTorioki } from 'getby.js/angular'
import { api } from './app/api'
import { App } from './app/app'
import { appConfig } from './app/app.config'
import { backend } from './backend'

// Only the server has this: on a server each request gets a client of its own, which sends the
// visitor's cookie to the site itself, and here the API is in the same process.
const config = mergeApplicationConfig(appConfig, {
  providers: [
    provideServerRendering(),
    provideTorioki({
      client: api,
      server: { fetch: async (request) => (await backend).fetch(request) },
      // The answer of a page has the status of a query that was refused.
      status: true,
    }),
  ],
})

export default (context: BootstrapContext) => bootstrapApplication(App, config, context)
