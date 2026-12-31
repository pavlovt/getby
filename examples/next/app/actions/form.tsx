'use client'

import { useActionDrops } from 'getby.js/next/client'
import { useQuery } from 'getby.js/react'
import { useActionState } from 'react'
import { api, type Todo } from '../../lib/api.ts'
import { add, addAndGo, addAndGoLate } from './actions.ts'

/** A form for a server action. When it has ended, what it dropped on the server is dropped here too. */
function ActionForm({ action, label }: { action: typeof add; label: string }) {
  const [state, run, pending] = useActionState(action, {})
  useActionDrops(api, pending)
  return (
    <form action={run} aria-label={label}>
      <input name="title" aria-label="Title" />{' '}
      <button type="submit" disabled={pending}>
        {label}
      </button>
      {state.error && <p role="alert">{state.error}</p>}
    </form>
  )
}

/** Not handed over by the server, so what it shows is what the browser has kept. */
export function Todos() {
  const todos = useQuery<Todo[]>(api, '/api/todos', { staleTime: 60_000 })
  return (
    <ul aria-label="Todos">
      {todos.current?.map((todo) => (
        <li key={todo.id}>{todo.title}</li>
      ))}
    </ul>
  )
}

export function ActionsPage() {
  return (
    <>
      <Todos />
      <ActionForm action={add} label="Add" />
      <ActionForm action={addAndGo} label="Add and leave" />
      <ActionForm action={addAndGoLate} label="Add and leave for a slow page" />
    </>
  )
}
