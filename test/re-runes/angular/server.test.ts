// No `page.js` here: this is a server, with no `document`.
import { action, bind, query } from '../../../src/re-runes/angular.js'
import { onServer } from '../server.js'

onServer('getby.js/re-runes/angular', { query, action, bind })
