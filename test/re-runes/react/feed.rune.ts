import { keyed } from '@re-runes/react/reactivity'
import { createClient } from '../../../src/index.js'
import { bind } from '../../../src/re-runes/react.js'
import type { ResourceCall } from '../../../src/reactive.js'

const { pages } = bind(
  createClient({
    baseURL: 'http://test',
    fetch: async (request: Request) => {
      const { searchParams } = new URL(request.url)
      return Response.json([`${searchParams.get('status')} ${searchParams.get('page') ?? 1}`])
    },
  }),
)

/** A list for each status, as `docs/re-runes.md` has it. */
export const feeds = keyed((status: string) =>
  pages<string[]>(() => ({ url: '/feed', query: { status } }), {
    next: (_, __, all): ResourceCall | undefined =>
      all.length < 2 ? { url: '/feed', query: { status, page: 2 } } : undefined,
  }),
)
