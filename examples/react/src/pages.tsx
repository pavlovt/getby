/** The pages of a visitor who is signed in. */

import { readEvents } from 'getby.js'
import { followChanges } from 'getby.js/browser'
import { useAction, useQuery, useStream } from 'getby.js/react'
import { useEffect, useState } from 'react'
import { api, type Todo } from './api.ts'
import { Link } from './router.tsx'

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

export function ChatPage() {
  const [message, setMessage] = useState('')
  // The messages of the conversation are the app's own state.
  const [turns, setTurns] = useState<{ question: string; answer: string }[]>([])
  const answer = useStream(
    api,
    async (message: string, signal) =>
      readEvents(await api.post<ReadableStream<Uint8Array>>('/api/chat', { message }, { signal })),
    {
      initial: '',
      reduce: (text, event) => {
        // A failure in the middle comes as an event named `error`: thrown here, it ends the run as failed.
        if (event.event === 'error') throw new Error(JSON.parse(event.data).title)
        return text + JSON.parse(event.data).text
      },
    },
  )

  // Only a whole answer is a turn: a run that was stopped, replaced or cut says so, with what had come.
  const send = async (question: string) => {
    const result = await answer.run(question)
    if (result.end === 'done') setTurns((before) => [...before, { question, answer: result.value }])
  }

  return (
    <>
      <Link href="/">Back</Link>
      <ul aria-label="Messages">
        {turns.map((turn, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the list only grows at its end.
          <li key={index}>
            {turn.question}: {turn.answer}
          </li>
        ))}
      </ul>
      <output aria-label="Answer">{answer.current}</output>
      {answer.error !== undefined && <p role="alert">{String(answer.error)}</p>}
      <form
        onSubmit={(event) => {
          event.preventDefault()
          void send(message)
        }}
      >
        <label>
          Message <input required value={message} onChange={(event) => setMessage(event.target.value)} />
        </label>{' '}
        <button type="submit">Send</button>{' '}
        <button type="button" disabled={!answer.pending} onClick={answer.stop}>
          Stop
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
