import { expect, type Page, test } from '@playwright/test'

/** `examples/offline`: the browser store, and what one tab drops, in the other. */

const signIn = async (page: Page, name: string) => {
  await page.getByLabel('Name').fill(name)
  await page.getByRole('button', { name: 'Sign in' }).click()
}

const todos = (page: Page) => page.getByRole('listitem')

test('a reload shows what was kept, with no request', async ({ page }) => {
  await page.goto('/')
  await signIn(page, `kept-${Date.now()}`)
  await expect(todos(page)).toHaveCount(2)

  const asked: string[] = []
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.startsWith('/api/')) asked.push(request.url())
  })
  await page.reload()
  await expect(todos(page)).toHaveCount(2)
  await expect(page.getByText('Signed in as kept-')).toBeVisible()
  expect(asked).toEqual([])
})

test('a write and a sign-out in one tab reach the other', async ({ context }) => {
  const one = await context.newPage()
  const two = await context.newPage()
  await one.goto('/')
  await signIn(one, `tabs-${Date.now()}`)
  await expect(todos(one)).toHaveCount(2)
  await two.goto('/')
  await expect(todos(two)).toHaveCount(2)

  await one.getByLabel('New todo').fill('Water the plants')
  await one.getByRole('button', { name: 'Add' }).click()
  await expect(todos(two)).toHaveCount(3)
  await expect(two.getByText('Water the plants')).toBeVisible()

  await one.getByRole('button', { name: 'Sign out' }).click()
  await expect(two.getByRole('button', { name: 'Sign in' })).toBeVisible()
  await expect(todos(two)).toHaveCount(0)

  // And nothing of it is on the disk.
  await two.reload()
  await expect(two.getByRole('button', { name: 'Sign in' })).toBeVisible()
  await expect(two.getByText('Water the plants')).toHaveCount(0)
})
