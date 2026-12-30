/** The pages of a visitor who is signed in. Each gives back a function that ends it. */
import { readEvents } from 'getby.js'
import { followChanges } from 'getby.js/browser'
import { api, type Todo } from './api.ts'
import { query, stream, view } from './view.ts'

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const made = document.createElement(tag)
  made.append(...children)
  return made
}

export function listPage(into: HTMLElement): () => void {
  const select = element('select', new Option('All', 'all'), new Option('Open', 'open'))
  const list = element('ul')
  list.ariaLabel = 'Todos'
  const title = element('input')
  title.required = true
  const form = element('form', element('label', 'New todo ', title), element('button', 'Add'))
  into.append(element('label', 'Show ', select), list, form)

  const todos = query<Todo[]>(api, () => ({ url: '/api/todos', query: { status: select.value } }), {
    keepPrevious: true,
  })
  const drawn = view(() => {
    const items = (todos.current ?? []).map((todo) => {
      const link = element('a', todo.title)
      link.href = `/todos/${todo.id}`
      return element('li', link, todo.done ? ' (done)' : '')
    })
    list.replaceChildren(
      ...(items.length ? items : [element('li', todos.loading ? 'Loading' : 'Nothing yet')]),
    )
  })
  // The source of the query reads the `select`, which is not followed: draw, so that it is read.
  select.onchange = () => drawn.draw()

  form.onsubmit = async (event) => {
    event.preventDefault()
    // The write drops the lists, and the query loads its own again.
    await api.post('/api/todos', { title: title.value })
    title.value = ''
  }

  // Somebody added or changed a todo, in this tab or another.
  const unfollow = followChanges(api, '/api/changes', {
    drops: '/api/todos',
    writeId: ({ data }) => JSON.parse(data).write,
  })

  return () => {
    unfollow()
    drawn.stop()
  }
}

export function chatPage(into: HTMLElement): () => void {
  const back = element('a', 'Back')
  back.href = '/'
  const list = element('ul')
  list.ariaLabel = 'Messages'
  const output = element('output')
  output.ariaLabel = 'Answer'
  const failure = element('p')
  failure.role = 'alert'
  const message = element('input')
  message.required = true
  const stop = element('button', 'Stop')
  stop.type = 'button'
  const form = element(
    'form',
    element('label', 'Message ', message),
    ' ',
    element('button', 'Send'),
    ' ',
    stop,
  )
  into.append(back, list, output, failure, form)

  const answer = stream(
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
  const drawn = view(() => {
    output.textContent = answer.current
    failure.textContent = answer.error ? String(answer.error) : ''
    failure.hidden = !answer.error
    stop.disabled = !answer.pending
  })

  stop.onclick = () => answer.stop()
  form.onsubmit = async (event) => {
    event.preventDefault()
    const question = message.value
    // Only a whole answer is a turn: a run that was stopped, replaced or cut says so, with what had come.
    const result = await answer.run(question)
    if (result.end === 'done') list.append(element('li', `${question}: ${result.value}`))
  }

  // The last reader of the answer goes with the view, and its request with it.
  return () => drawn.stop()
}

export function todoPage(into: HTMLElement, id: string): () => void {
  const back = element('a', 'Back')
  back.href = '/'
  const body = element('div')
  into.append(back, body)

  const todo = query<Todo>(api, () => `/api/todos/${id}`)
  const drawn = view(() => {
    const found = todo.current
    if (!found) {
      body.replaceChildren(element('p', todo.error ? 'Not found' : 'Loading'))
      return
    }
    const toggle = element('button', found.done ? 'Mark open' : 'Mark done')
    toggle.onclick = () => api.patch(`/api/todos/${id}`, { done: !found.done })
    body.replaceChildren(
      element('h1', found.title),
      element('p', `Status: ${found.done ? 'Done' : 'Open'}`),
      toggle,
    )
  })
  return () => drawn.stop()
}
