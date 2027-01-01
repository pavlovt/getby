import type { ApplicationConfig } from '@angular/core'
import { provideClientHydration } from '@angular/platform-browser'
import { provideGetby } from 'getby.js/angular'
import { api } from './api'

export const appConfig: ApplicationConfig = {
  providers: [provideClientHydration(), provideGetby({ client: api })],
}
