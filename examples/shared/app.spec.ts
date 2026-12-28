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

test('the browser asks for nothing while it takes the page over', async ({ page }) => {
  test.skip(!app.hydrates, 'the data is not handed over yet')
  await signIn(page)
  const asked: string[] = []
  page.on('request', (request) => {
    if (/\/api\/(todos|me)\b/.test(request.url())) asked.push(request.url())
  })
  await page.reload()
  await ready(page)
  await expect(todos(page)).toHaveCount(2)
  await page.waitForTimeout(500)
  expect(asked).toEqual([])
})
