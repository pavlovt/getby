/** `getby.js/reactive` with no framework: the pages of the examples, drawn by hand. */
import { api, visitor } from './api.ts'
import { chatPage, listPage, todoPage } from './pages.ts'

const main = document.querySelector('main')!
let leave = () => {}

/** Draws the page of the address, for whoever is signed in. */
async function show(): Promise<void> {
  const user = await visitor()
  leave()
  leave = () => {}
  main.replaceChildren()

  if (!user) {
    main.innerHTML = '<form><label>Name <input name="name" required></label> <button>Sign in</button></form>'
    const form = main.querySelector('form')!
    form.onsubmit = async (event) => {
      event.preventDefault()
      await api.post('/api/sign-in', { name: new FormData(form).get('name') })
      await changed()
    }
  } else {
    const header = document.createElement('header')
    const out = document.createElement('button')
    out.textContent = 'Sign out'
    out.onclick = async () => {
      await api.post('/api/sign-out')
      await changed()
    }
    const name = document.createElement('span')
    name.textContent = `Signed in as ${user.name}`
    header.append(name, ' ', out)
    main.append(header)
    const id = location.pathname.match(/^\/todos\/(\d+)$/)?.[1]
    if (location.pathname === '/chat') leave = chatPage(main)
    else leave = id ? todoPage(main, id) : listPage(main)
  }
  main.dataset.ready = 'true'
}

/** A visitor who comes or goes sees nothing of the one before. */
async function changed(): Promise<void> {
  leave()
  leave = () => {}
  await api.invalidate()
  await show()
}

// Links of this page change the address without loading it again, so the cache is kept.
document.addEventListener('click', (event) => {
  const link = (event.target as Element).closest('a')
  if (!link || link.origin !== location.origin) return
  event.preventDefault()
  history.pushState(null, '', link.href)
  void show()
})
addEventListener('popstate', () => void show())

await show()
