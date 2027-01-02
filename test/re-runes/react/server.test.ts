// No `page.js` here: this is a server, with no `document`.
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { createClient } from '../../../src/index.js'
import { action, bind, query } from '../../../src/re-runes/react.js'
import { onServer } from '../server.js'
import { makeShared, shared } from './state.rune.js'

onServer('getby.js/re-runes/react', { query, action, bind })

// Imports the query of a rune file, as a component of an app does.
function User() {
  const { current, loading } = shared.user!
  return createElement('p', null, `${current?.at ?? 'none'} ${loading}`)
}

describe('getby.js/re-runes/react on a server', () => {
  it('renders what the browser has at its first read, and asks nothing', async () => {
    let asked = 0
    // As a module of an app makes it: on a server it is shared between visitors.
    const api = createClient({
      baseURL: 'http://test',
      fetch: async () => Response.json({ n: ++asked }),
    })
    makeShared(api)
    expect(renderToString(createElement(User))).toBe('<p>none true</p>')
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(asked).toBe(0)
  })

  it.each([1, 0, ''])('takes the value %j of a source as one', async (value) => {
    const api = createClient({ baseURL: 'http://test', fetch: async () => Response.json('ok') })
    const one = bind(api).resource(
      () => value,
      (_, { api }) => api('/a'),
    )
    expect(await one.load()).toBe('ok')
  })
})
