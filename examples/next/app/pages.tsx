'use client'

import { followChanges } from 'getby.js/browser'
import { useAction, useQuery } from 'getby.js/react'
import Link from 'next/link'
/** The two pages of a visitor who is signed in. */
import { useEffect, useState } from 'react'
import { api, type Todo } from '../lib/api.ts'

export function ListPage() {
  const [status, setStatus] = useState('all')
  const [title, setTitle] = useState('')
  // The source is written here, a new object at each render: equal values are one source.
  const todos = useQuery<Todo[]>(api, { url: '/api/todos', query: { status } }, { keepPrevious: true })

  // The write drops the lists, and the query loads its own again.
  const add = useAction(api, async (text: string) => {
    await api.post('/api/todos', { title: text })
    setTitle('')
  })

  // Somebody added or changed a todo, in this tab or another.
  useEffect(
    () =>
      followChanges(api, '/api/changes', {
        drops: '/api/todos',
        writeId: ({ data }) => JSON.parse(data).write,
      }),
    [],
  )

  const list = todos.current ?? []
  return (
    <>
      <label>
        Show{' '}
        <select value={status} onChange={(event) => setStatus(event.target.value)}>
          <option value="all">All</option>
          <option value="open">Open</option>
        </select>
      </label>
      <ul aria-label="Todos">
        {list.map((todo) => (
          <li key={todo.id}>
            <Link href={`/todos/${todo.id}`}>{todo.title}</Link>
            {todo.done ? ' (done)' : ''}
          </li>
        ))}
        {list.length === 0 && <li>{todos.loading ? 'Loading' : 'Nothing yet'}</li>}
      </ul>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          void add.run(title)
        }}
      >
        <label>
          New todo <input required value={title} onChange={(event) => setTitle(event.target.value)} />
        </label>{' '}
        <button type="submit" disabled={add.pending}>
          Add
        </button>
      </form>
    </>
  )
}

export function TodoPage({ id }: { id: string }) {
  const todo = useQuery<Todo>(api, `/api/todos/${id}`)
  const found = todo.current

  // Shown at once, and put back if the server refuses. The write drops the path, so the server has the last word.
  const toggle = () =>
    todo.change(
      (old) => old && { ...old, done: !old.done },
      () => api.patch(`/api/todos/${id}`, { done: !found?.done }),
    )

  return (
    <>
      <Link href="/">Back</Link>
      {found ? (
        <div>
          <h1>{found.title}</h1>
          <p>Status: {found.done ? 'Done' : 'Open'}</p>
          <button type="button" onClick={() => void toggle().catch(() => {})}>
            {found.done ? 'Mark open' : 'Mark done'}
          </button>
        </div>
      ) : (
        <p>{todo.error ? 'Not found' : 'Loading'}</p>
      )}
    </>
  )
}
