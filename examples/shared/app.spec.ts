/**
 * What every example app does, whatever it is made with. An app has to set `data-ready="true"`
 * on its `<main>` when it can be used.
 */
import { expect, type Page, test } from '@playwright/test'
import { apps } from './apps.ts'

const app = apps[process.env.APP ?? '']!

// Each test is another visitor, so no test sees what another wrote.
const newName = () => `u-${Math.random().toString(36).slice(2, 12)}`

const ready = (page: Page) => page.locator('main[data-ready="true"]').waitFor()
const todos = (page: Page) => page.getByRole('list', { name: 'Todos' }).getByRole('listitem')

async function signIn(page: Page, name = newName()): Promise<string> {
  await page.goto('/')
  await ready(page)
  await page.getByLabel('Name').fill(name)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByText(`Signed in as ${name}`)).toBeVisible()
  await expect(todos(page)).toHaveText([/Read the guide/, /Try the cache/])
  return name
}

async function add(page: Page, title: string): Promise<void> {
  await page.getByLabel('New todo').fill(title)
  await page.getByRole('button', { name: 'Add' }).click()
}

test('a filter changes the list', async ({ page }) => {
  await signIn(page)
  await page.getByLabel('Show').selectOption('open')
  await expect(todos(page)).toHaveText([/Try the cache/])
  await page.getByLabel('Show').selectOption('all')
  await expect(todos(page)).toHaveCount(2)
})

test('a write shows in the list', async ({ page }) => {
  await signIn(page)
  await add(page, 'Write an example')
  await expect(todos(page)).toHaveText([/Read the guide/, /Try the cache/, /Write an example/])
})

test('a write of the page asks for the list once, and not again at its own event', async ({ page }) => {
  await signIn(page)
  const asked: string[] = []
  page.on('request', (request) => {
    if (request.method() === 'GET' && /\/api\/todos\b/.test(request.url())) asked.push(request.url())
  })
  await add(page, 'Counted once')
  await expect(todos(page)).toHaveText([/Read the guide/, /Try the cache/, /Counted once/])
  // The event of the write has come by now: the server sends it before it answers the write.
  await page.waitForTimeout(500)
  expect(asked).toHaveLength(1)
})

test('one record is read and changed', async ({ page }) => {
  await signIn(page)
  await page.getByRole('link', { name: 'Try the cache' }).click()
  await expect(page.getByRole('heading', { name: 'Try the cache' })).toBeVisible()
  await expect(page.getByText('Status: Open')).toBeVisible()
  await page.getByRole('button', { name: 'Mark done' }).click()
  await expect(page.getByText('Status: Done')).toBeVisible()
  await page.getByRole('link', { name: 'Back' }).click()
  await expect(todos(page).nth(1)).toHaveText('Try the cache (done)')
})

test('two visitors see their own lists', async ({ page, browser }) => {
  await signIn(page)
  await add(page, 'Only mine')
  await expect(todos(page)).toHaveCount(3)
  const other = await browser.newContext()
  await signIn(await other.newPage())
  await other.close()
})

test('signing out leaves nothing of the visitor', async ({ page }) => {
  await signIn(page)
  await add(page, 'Only mine')
  await expect(todos(page)).toHaveCount(3)
  await page.getByRole('button', { name: 'Sign out' }).click()
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible()
  await expect(page.getByText('Only mine')).toHaveCount(0)
  const name = newName()
  await page.getByLabel('Name').fill(name)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(todos(page)).toHaveCount(2)
})

test('a change made in another tab arrives', async ({ page, context }) => {
  await signIn(page)
  const second = await context.newPage()
  await second.goto('/')
  await ready(second)
  await expect(todos(second)).toHaveCount(2)
  await add(page, 'From the first tab')
  await expect(todos(second)).toHaveCount(3)
})

test('the page arrives from the server with its data', async ({ page }) => {
  test.skip(!app.ssr, 'no server rendering')
  await signIn(page)
  const html = await (await page.request.get('/')).text()
  expect(html).toContain('Try the cache')
})

test('the HTML of one visitor has nothing of another', async ({ page, browser }) => {
  test.skip(!app.ssr, 'no server rendering')
  await signIn(page)
  await add(page, 'Only mine')
  await expect(todos(page)).toHaveCount(3)
  const other = await browser.newContext()
  const second = await other.newPage()
  await signIn(second)
  const html = await (await second.request.get('/')).text()
  expect(html).toContain('Try the cache')
  expect(html).not.toContain('Only mine')
  await other.close()
})

test('visitors at the same time get their own pages', async ({ browser }) => {
  test.skip(!app.ssr, 'no server rendering')
  const visitors = await Promise.all(
    Array.from({ length: 4 }, async () => {
      const context = await browser.newContext()
      const page = await context.newPage()
      const name = await signIn(page)
      await add(page, `Mine of ${name}`)
      await expect(todos(page)).toHaveCount(3)
      return { context, page, name }
    }),
  )
  // All of them ask at once, several times, so that their requests are rendered side by side.
  for (let round = 0; round < 5; round++) {
    const pages = await Promise.all(
      visitors.map(async ({ page }) => (await page.request.get(round % 2 ? '/todos/2' : '/')).text()),
    )
    pages.forEach((html, index) => {
      visitors.forEach(({ name }, other) => {
        if (round % 2 === 0 && other === index) expect(html).toContain(`Mine of ${name}`)
        if (other !== index) expect(html).not.toContain(name)
      })
      expect(html).toContain('Try the cache')
    })
  }
  await Promise.all(visitors.map(({ context }) => context.close()))
})

test('the browser asks for nothing while it takes the page over', async ({ page }) => {
  test.skip(!app.hydrates, 'the data is not handed over yet')
  await signIn(page)
  await add(page, 'Only mine')
  await expect(todos(page)).toHaveCount(3)
  // A page that differs from the HTML of the server is an error of the framework, in the console.
  const errors: string[] = []
  page.on('console', (message) => {
    if (message.type() === 'error' || message.type() === 'warning') errors.push(message.text())
  })
  page.on('pageerror', (error) => errors.push(String(error)))
  const asked: string[] = []
  page.on('request', (request) => {
    if (/\/api\/(todos|me)\b/.test(request.url())) asked.push(request.url())
  })
  await page.reload()
  await ready(page)
  await expect(todos(page)).toHaveCount(3)
  await page.waitForTimeout(500)
  expect(asked).toEqual([])
  expect(errors).toEqual([])
})

test('a page of a todo that is not there answers 404, and the browser does not ask again', async ({
  page,
}) => {
  test.skip(!app.status, "the status of the page is the app's to set")
  await signIn(page)
  const answer = await page.request.get('/todos/999')
  expect(answer.status()).toBe(404)
  expect(await answer.text()).toContain('Not found')
  // A page that is there keeps its status.
  expect((await page.request.get('/todos/2')).status()).toBe(200)

  const errors: string[] = []
  page.on('console', (message) => {
    // The browser itself logs the status of the page.
    if (message.type() === 'warning' || (message.type() === 'error' && !/404/.test(message.text()))) {
      errors.push(message.text())
    }
  })
  page.on('pageerror', (error) => errors.push(String(error)))
  const asked: string[] = []
  page.on('request', (request) => {
    if (/\/api\/todos\b/.test(request.url())) asked.push(request.url())
  })
  await page.goto('/todos/999')
  await ready(page)
  await expect(page.getByText('Not found')).toBeVisible()
  await page.waitForTimeout(500)
  expect(asked).toEqual([])
  expect(errors).toEqual([])
})
