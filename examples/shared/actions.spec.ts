// The server actions of Next.js: what one writes on the server is new in the browser.
import { expect, type Page, test } from '@playwright/test'

const todos = (page: Page) => page.getByRole('list', { name: 'Todos' }).getByRole('listitem')

async function open(page: Page, path = '/actions'): Promise<void> {
  await page.goto(path)
  await page.locator('main[data-ready="true"]').waitFor()
  await page.getByLabel('Name').fill(`u-${Math.random().toString(36).slice(2, 12)}`)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(todos(page)).toHaveCount(2)
}

async function send(page: Page, form: string, title: string): Promise<void> {
  const one = page.getByRole('form', { name: form, exact: true })
  await one.getByLabel('Title').fill(title)
  await one.getByRole('button').click()
}

test('an action that stays on its page: the kept list is asked for again, once', async ({ page }) => {
  await open(page)
  let asked = 0
  page.on('request', (request) => {
    if (request.method() === 'GET' && new URL(request.url()).pathname === '/api/todos') asked++
  })
  await send(page, 'Add', 'By an action')
  await expect(todos(page)).toHaveCount(3)
  await expect(todos(page).filter({ hasText: 'By an action' })).toBeVisible()
  await page.waitForTimeout(300)
  expect(asked).toBe(1)
  await send(page, 'Add', 'By a second one')
  await expect(todos(page)).toHaveCount(4)
})

test('an action that leads to another page: the list there is new', async ({ page }) => {
  await open(page)
  await send(page, 'Add and leave', 'On the way')
  await expect(page.getByRole('heading', { name: 'Added' })).toBeVisible()
  await expect(todos(page).filter({ hasText: 'On the way' })).toBeVisible()
})

// A page that renders for longer than such a cookie used to live: ten seconds.
test('an action whose page takes long to render again: the list is new', async ({ page }) => {
  await open(page, '/actions/slow')
  await send(page, 'Add', 'After a while')
  await expect(todos(page).filter({ hasText: 'After a while' })).toBeVisible({ timeout: 20_000 })
})

test('an action that leads to a page that takes long to render: the list there is new', async ({ page }) => {
  await open(page)
  await send(page, 'Add and leave for a slow page', 'Late')
  await expect(page.getByRole('heading', { name: 'Added' })).toBeVisible({ timeout: 20_000 })
  await expect(todos(page).filter({ hasText: 'Late' })).toBeVisible()
})

test('an action that wrote nothing drops nothing', async ({ page }) => {
  await open(page)
  let asked = 0
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/api/todos') asked++
  })
  await send(page, 'Add', ' ')
  await expect(page.getByRole('alert').filter({ hasText: 'A todo has a title' })).toBeVisible()
  expect(asked).toBe(0)
})
