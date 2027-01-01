// No `page.js` here: this is a server, with no `document`.
import { describe, expect, it } from 'vitest'
import { createSSRApp, h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { createClient } from '../../../src/index.js'
import { action, bind, query } from '../../../src/re-runes/vue.js'
import { onServer } from '../server.js'
import { makeShared, shared } from './state.rune.js'

onServer('getby.js/re-runes/vue', { query, action, bind })

describe('getby.js/re-runes/vue on a server', () => {
  it('renders what the browser has at its first read, and asks nothing', async () => {
    let asked = 0
    // As a module of an app makes it: on a server it is shared between visitors.
    const api = createClient({
      baseURL: 'http://test',
      fetch: async () => Response.json({ n: ++asked }),
    })
    makeShared(api)
    const app = createSSRApp({
      render: () => h('p', `${shared.user!.current?.at ?? 'none'} ${shared.user!.loading}`),
    })
    expect(await renderToString(app)).toBe('<p>none true</p>')
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(asked).toBe(0)
  })
})
