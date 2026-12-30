import { expect, type Page, test } from '@playwright/test'

/** `examples/live`: a list that follows changes made elsewhere, and a stream read as it comes. */

const signIn = async (page: Page, name: string) => {
  await page.goto('/')
  await page.getByLabel('Name').fill(name)
  await page.getByRole('button', { name: 'Sign in' }).click()
}

const todos = (page: Page) => page.locator('ul > li')
const events = (page: Page) => page.locator('#events > li')

const add = async (page: Page, title: string) => {
  await page.getByLabel('New todo').fill(title)
  await page.getByRole('button', { name: 'Add' }).click()
}

test('a change made in another browser arrives, and its event is read', async ({ browser }) => {
  // Two browsers of one visitor: they share nothing but the server.
  const name = `live-${Date.now()}`
  const one = await (await browser.newContext()).newPage()
  const two = await (await browser.newContext()).newPage()
  await signIn(one, name)
  await signIn(two, name)
  await expect(todos(two)).toHaveCount(2)

  await add(one, 'Water the plants')
  await expect(todos(two)).toHaveCount(3)

  await two.getByRole('button', { name: 'Watch' }).click()
  await expect(two.getByRole('button', { name: 'Stop' })).toBeEnabled()
  await add(one, 'Feed the cat')
  await expect(events(two).last()).toContainText('"changed":true')
  await expect(todos(two)).toHaveCount(4)

  await two.getByRole('button', { name: 'Stop' }).click()
  await expect(two.getByRole('button', { name: 'Watch' })).toBeEnabled()
  await one.context().close()
  await two.context().close()
})
