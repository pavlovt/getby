/**
 * The browser store, and the drops of one tab in the others: what was fetched is there after a
 * reload, and signing out in one tab empties them all.
 */
import { createClient } from 'getby.js'
import { indexedDBStore, syncTabs } from 'getby.js/browser'
import { query, view } from '../../vanilla/src/view.ts'

interface Todo {
  id: number
  title: string
  done: boolean
}

const minute = 60_000

const api = createClient({
  cache: { store: indexedDBStore({ name: 'todos' }), staleTime: minute, gcTime: 60 * minute },
})
syncTabs(api)

const me = query<{ name: string }>(api, () => '/api/me')
// A `401` is a failure, and the answer before stays beside it: the error is asked first.
const signedIn = () => (me.error ? undefined : me.current)
const todos = query<Todo[]>(api, () => (signedIn() ? '/api/todos' : null))

const main = document.querySelector('main')!
const signIn = document.querySelector<HTMLFormElement>('#sign-in')!
const list = document.querySelector<HTMLElement>('#list')!
const add = document.querySelector<HTMLFormElement>('#add')!

const field = (form: HTMLFormElement, name: string) => String(new FormData(form).get(name))

signIn.onsubmit = async (event) => {
  event.preventDefault()
  await api.post('/api/sign-in', { name: field(signIn, 'name') })
  // Who comes sees nothing of who was there before, in this tab and in the others.
  await api.invalidate()
}

document.querySelector<HTMLButtonElement>('#sign-out')!.onclick = async () => {
  await api.post('/api/sign-out')
  await api.invalidate()
}

add.onsubmit = async (event) => {
  event.preventDefault()
  // The write drops the list, here and in the other tabs.
  await api.post('/api/todos', { title: field(add, 'title') })
  add.reset()
}

view(() => {
  const user = signedIn()
  const known = me.current !== undefined || me.error !== undefined
  signIn.hidden = !known || user !== undefined
  list.hidden = user === undefined
  list.querySelector('#who')!.textContent = user ? `Signed in as ${user.name}` : ''
  list.querySelector('ul')!.replaceChildren(
    ...(user ? (todos.current ?? []) : []).map((todo) => {
      const item = document.createElement('li')
      item.textContent = todo.title
      return item
    }),
  )
  if (known) main.dataset.ready = 'true'
})
