import { Hydrate } from 'getby.js/react'
import { optional } from '../lib/api.ts'
import { serverApi } from '../lib/server.ts'
import { ListPage } from './pages.tsx'

export default async function Page() {
  // Written as the query of `ListPage` has it: a call is known by its URL and its query.
  const api = serverApi()
  await optional(api('/api/todos', { query: { status: 'all' } }))
  return (
    <Hydrate data={api.dehydrate()}>
      <ListPage />
    </Hydrate>
  )
}
