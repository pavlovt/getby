import type { ApplicationConfig } from '@angular/core'
import { provideClientHydration } from '@angular/platform-browser'
import { provideTorioki } from 'getby.js/angular'
import { api } from './api'

export const appConfig: ApplicationConfig = {
  providers: [provideClientHydration(), provideTorioki({ client: api })],
}
