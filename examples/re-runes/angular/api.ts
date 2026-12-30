/** The client of the app, named once: the rune file calls what `bind` gives, and names no client. */
import { bind } from 'getby.js/re-runes/angular'
import { api } from '../api.ts'

export { api }
export const { query, action, stream, resource } = bind(api)
