/**
 * Streams: a list that follows the changes made elsewhere, and an event stream read as it comes.
 */
import { createClient, readEvents } from 'getby.js'
import { followChanges } from 'getby.js/browser'
import { query, view } from '../../vanilla/src/view.ts'

interface Todo {
  id: number
  title: string
  done: boolean
}

const api = createClient({ writeId: true, cache: { staleTime: 60_000 } })

const me = query<{ name: string }>(api, () => '/api/me')
const signedIn = () => (me.error ? undefined : me.current)
const todos = query<Todo[]>(api, () => (signedIn() ? '/api/todos' : null))

const main = document.querySelector('main')!
const signIn = document.querySelector<HTMLFormElement>('#sign-in')!
const list = document.querySelector<HTMLElement>('#list')!
const add = document.querySelector<HTMLFormElement>('#add')!
const events = document.querySelector<HTMLOListElement>('#events')!
const watch = document.querySelector<HTMLButtonElement>('#watch')!
const stop = document.querySelector<HTMLButtonElement>('#stop')!

const field = (form: HTMLFormElement, name: string) => String(new FormData(form).get(name))

/** Stops what follows the feed: there is one while somebody is signed in. */
let unfollow: (() => void) | undefined
/** Ends the request that is watched. */
let watching: AbortController | undefined

signIn.onsubmit = async (event) => {
  event.preventDefault()
  await api.post('/api/sign-in', { name: field(signIn, 'name') })
  await api.invalidate()
}

document.querySelector<HTMLButtonElement>('#sign-out')!.onclick = async () => {
  watching?.abort()
  unfollow?.()
  unfollow = undefined
  events.replaceChildren()
  await api.post('/api/sign-out')
  await api.invalidate()
}

add.onsubmit = async (event) => {
  event.preventDefault()
  await api.post('/api/todos', { title: field(add, 'title') })
  add.reset()
}

watch.onclick = async () => {
  watching = new AbortController()
  watch.disabled = true
  stop.disabled = false
  try {
    const feed = await api<ReadableStream<Uint8Array>>('/api/changes', {
      responseType: 'stream',
      // The same URL is followed already: see the page of Streams.
      cache: 'no-store',
      signal: watching.signal,
    })
    for await (const { id, data } of readEvents(feed)) {
      const item = document.createElement('li')
      item.textContent = `${id}: ${data}`
      events.append(item)
    }
  } catch (error) {
    // An abort is how it is stopped.
    if (!watching.signal.aborted) console.error(error)
  }
  watch.disabled = false
  stop.disabled = true
}

stop.onclick = () => watching?.abort()

view(() => {
  const user = signedIn()
  const known = me.current !== undefined || me.error !== undefined
  signIn.hidden = !known || user !== undefined
  list.hidden = user === undefined
  if (user)
    unfollow ??= followChanges(api, '/api/changes', {
      drops: '/api/todos',
      writeId: ({ data }) => JSON.parse(data).write,
    })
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
