'use server'

import { redirect } from 'next/navigation'
import { serverApi } from '../../lib/server.ts'

export interface State {
  error?: string
}

const titleOf = (form: FormData) => String(form.get('title') ?? '').trim()

/** The write is made on the server. `serverApi` tells the browser what it dropped. */
export async function add(_: State, form: FormData): Promise<State> {
  const title = titleOf(form)
  if (!title) return { error: 'A todo has a title' }
  await serverApi().post('/api/todos', { title })
  return {}
}

export async function addAndGo(state: State, form: FormData): Promise<State> {
  const { error } = await add(state, form)
  if (error) return { error }
  redirect('/actions/done')
}

export async function addAndGoLate(state: State, form: FormData): Promise<State> {
  const { error } = await add(state, form)
  if (error) return { error }
  redirect('/actions/late')
}
