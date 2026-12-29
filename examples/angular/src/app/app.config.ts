import type { ApplicationConfig } from '@angular/core'
import { provideClientHydration } from '@angular/platform-browser'
import { provideTorioki } from 'torioki/angular'
import { api } from './api'

export const appConfig: ApplicationConfig = {
  providers: [provideClientHydration(), provideTorioki({ client: api })],
}
