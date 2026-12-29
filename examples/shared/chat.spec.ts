/**
 * The chat page of every example app: an answer that comes in parts, from the route of
 * `examples/ai/server`, which `examples/api` mounts. The model there is not one: words in a message
 * make it slow or busy, and `/api/chat/calls` says what it got and whether its reader left.
 */
import { expect, type Page, test } from '@playwright/test'
import { apps } from './apps.ts'

const app = apps[process.env.APP ?? '']!

// Each test is another visitor, and each message another one, so no test sees what another asked.
const newName = () => `u-${Math.random().toString(36).slice(2, 12)}`

/** A question whose answer takes some seconds, with words that can be looked for. */
const long = () => `${newName()} ${Array.from({ length: 200 }, (_, index) => `w${index}`).join(' ')} [slow]`

const answer = (page: Page) => page.getByRole('status', { name: 'Answer' })
const messages = (page: Page) => page.getByRole('list', { name: 'Messages' }).getByRole('listitem')
// Only in `main`: Next has an alert of its own beside it, which reads out the route.
const failure = (page: Page) => page.getByRole('main').getByRole('alert')
const stop = (page: Page) => page.getByRole('button', { name: 'Stop' })
// By its role: the list of messages has a label that starts the same way.
const input = (page: Page) => page.getByRole('textbox', { name: 'Message' })

async function open(page: Page): Promise<string> {
  const name = newName()
  await page.goto('/chat')
  await page.locator('main[data-ready="true"]').waitFor()
  await page.getByLabel('Name').fill(name)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByText(`Signed in as ${name}`)).toBeVisible()
  await expect(input(page)).toBeVisible()
  return name
}

async function ask(page: Page, message: string): Promise<void> {
  await input(page).fill(message)
  await page.getByRole('button', { name: 'Send' }).click()
}

/** What the model got: how often this message, and whether the reader of the last one left. */
async function calls(page: Page, message: string): Promise<{ asked: number; left: boolean }> {
  const response = await page.request.get('/api/chat/calls', { params: { message } })
  return response.json()
}

test('the text comes in parts', async ({ page }) => {
  await open(page)
  // Every text that the answer has on the way.
  await answer(page).evaluate((element) => {
    const seen: string[] = []
    Object.assign(window, { seen })
    new MutationObserver(() => seen.push(element.textContent ?? '')).observe(element, {
      childList: true,
      characterData: true,
      subtree: true,
    })
  })
  const words = Array.from({ length: 30 }, (_, index) => `w${index}`).join(' ')
  await ask(page, `${words} [slow]`)
  await expect(answer(page)).toHaveText(`You said: ${words}`)
  await expect(stop(page)).toBeDisabled()

  const whole = (await answer(page).textContent())!
  const seen = await page.evaluate(() => (window as unknown as { seen: string[] }).seen)
  const parts = [...new Set(seen)].filter((text) => text !== '' && text !== whole)
  expect(parts.length).toBeGreaterThan(2)
  for (const part of parts) expect(whole.startsWith(part)).toBe(true)
  await expect(messages(page)).toHaveText([`${words} [slow]: You said: ${words}`])
})

test('Stop ends the answer, and the model sees it', async ({ page }) => {
  await open(page)
  const message = long()
  await ask(page, message)
  await expect(answer(page)).toContainText('w3')
  await stop(page).click()
  await expect(stop(page)).toBeDisabled()

  const kept = (await answer(page).textContent())!
  await expect.poll(() => calls(page, message)).toEqual({ asked: 1, left: true })
  expect(kept).not.toContain('w199')
  await expect(answer(page)).toHaveText(kept)
  // A stop is no failure, and half an answer is no turn of the conversation.
  await expect(failure(page)).toBeHidden()
  await expect(messages(page)).toHaveCount(0)
})

test('a second question ends the first', async ({ page }) => {
  await open(page)
  const first = long()
  const second = newName()
  await ask(page, first)
  await expect(answer(page)).toContainText('w3')
  await ask(page, second)

  await expect(answer(page)).toHaveText(`You said: ${second}`)
  await expect.poll(() => calls(page, first)).toEqual({ asked: 1, left: true })
  // Nothing of the first comes after.
  await expect(answer(page)).toHaveText(`You said: ${second}`)
  // The list has whole answers only: the first one was ended.
  await expect(messages(page)).toHaveText([`${second}: You said: ${second}`])
})

test('a busy model is an error, and the next try works', async ({ page }) => {
  await open(page)
  const word = newName()
  const message = `${word} [429]`
  await ask(page, message)
  await expect(failure(page)).toContainText('429')
  await expect(answer(page)).toHaveText('')
  await expect(stop(page)).toBeDisabled()

  await ask(page, message)
  await expect(answer(page)).toHaveText(`You said: ${word}`)
  await expect(failure(page)).toBeHidden()
  expect((await calls(page, message)).asked).toBe(2)
})

test('a model that is cut in the middle is an error, and what came is no whole answer', async ({ page }) => {
  await open(page)
  const word = newName()
  // The headers have gone out with a 200, so the route can only say it in the stream.
  await ask(page, `${word} one two three four [cut]`)
  await expect(failure(page)).toBeVisible()
  await expect(stop(page)).toBeDisabled()
  const kept = (await answer(page).textContent())!
  expect(kept).toContain('You said:')
  expect(kept).not.toContain('undefined')
  expect(kept).not.toContain('four')
  await expect(messages(page)).toHaveCount(0)

  await ask(page, word)
  await expect(answer(page)).toHaveText(`You said: ${word}`)
  await expect(failure(page)).toBeHidden()
  await expect(messages(page)).toHaveText([`${word}: You said: ${word}`])
})

test('leaving the page ends the request', async ({ page }) => {
  await open(page)
  const message = long()
  await ask(page, message)
  await expect(answer(page)).toContainText('w3')
  // A load of another page would end the request by itself: this one is not to be.
  await page.evaluate(() => Object.assign(window, { kept: true }))
  await page.getByRole('link', { name: 'Back' }).click()
  await expect(page.getByRole('list', { name: 'Todos' })).toBeVisible()

  await expect.poll(() => calls(page, message)).toEqual({ asked: 1, left: true })
  expect(await page.evaluate(() => 'kept' in window)).toBe(true)
})

test('the HTML of the server has no answer', async ({ page }) => {
  test.skip(!app.ssr, 'no server rendering')
  const name = await open(page)
  const word = newName()
  await ask(page, word)
  await expect(answer(page)).toHaveText(`You said: ${word}`)

  const html = await (await page.request.get('/chat')).text()
  // The page of this visitor was rendered, with no question and no answer.
  expect(html).toContain(name)
  expect(html).toContain('aria-label="Answer"')
  expect(html).not.toContain('You said')
  expect(html).not.toContain(word)
})
