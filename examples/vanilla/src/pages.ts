/** The two pages of a visitor who is signed in. Each gives back a function that ends it. */
import { followChanges } from 'torioki/browser'
import { api, type Todo } from './api.ts'
import { query, view } from './view.ts'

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
  const unfollow = followChanges(api, '/api/changes', { drops: '/api/todos' })

  return () => {
    unfollow()
    drawn.stop()
  }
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
