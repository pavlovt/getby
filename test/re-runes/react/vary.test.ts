import '../page.js'
import { keyed } from '@re-runes/react/reactivity'
import { describe, expect, it, vi } from 'vitest'
import { createClient } from '../../../src/index.js'
import { bind } from '../../../src/re-runes/react.js'
import { follow, state } from './state.rune.js'

describe('a header of `vary` that a resource depends on', () => {
  it('is in the call, so that a kept resource asks again and shows no other answer', async () => {
    const token = state('one')
    const api = createClient({
      baseURL: 'http://test',
      cache: { vary: ['x-share'] },
      fetch: async (input, init) =>
        Response.json(
          { of: new Request(input, init).headers.get('x-share') },
          { headers: { 'cache-control': 'private' } },
        ),
    })
    const shares = keyed((id: number) =>
      bind(api).resource<{ of: string }>(() => ({
        url: `/shares/${id}`,
        headers: { 'x-share': token.get() },
        cache: { staleTime: 60_000 },
      })),
    )
    const seen: (string | undefined)[] = []
    const read = () => follow(() => void seen.push(shares.of(1).current?.of))

    const first = read()
    await vi.waitFor(() => expect(seen).toContain('one'))
    first()
    token.set('two')
    seen.length = 0
    const second = read()
    await vi.waitFor(() => expect(seen).toContain('two'))
    second()
    expect(seen).not.toContain('one')
  })
})
