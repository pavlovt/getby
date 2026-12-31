import { Hydrate } from 'getby.js/react'
import { notFound } from 'next/navigation'
import { optional } from '../../../lib/api.ts'
import { serverApi } from '../../../lib/server.ts'
import { TodoPage } from '../../pages.tsx'

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  // The visitor wrote it. Only a number becomes a part of a path that is asked with their cookies.
  if (!/^\d+$/.test(id)) notFound()
  const api = serverApi()
  await optional(api(`/api/todos/${id}`))
  return (
    <Hydrate data={api.dehydrate()}>
      <TodoPage id={id} />
    </Hydrate>
  )
}
