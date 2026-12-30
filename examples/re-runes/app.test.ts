/** Each app, mounted on a page: what is shown follows the rune state and the writes. */
import { expect, it, vi } from 'vitest'

const framework = process.env.FRAMEWORK!

it(`shows the todos in ${framework}`, async () => {
  const { start } = await import(`./${framework}/main.${framework === 'react' ? 'tsx' : 'ts'}`)
  const element = document.body.appendChild(document.createElement('div'))
  const stop = await start(element)
  const shown = () => [...element.querySelectorAll('li')].map((li) => li.textContent?.trim())
  const click = (id: string) => element.querySelector<HTMLButtonElement>(`#${id}`)!.click()

  const left = () => element.querySelector('#open')?.textContent?.trim()

  await vi.waitFor(() => expect(shown()).toEqual(['Read it from a component']))
  await vi.waitFor(() => expect(left()).toBe('1 to do'))
  click('done')
  await vi.waitFor(() => expect(shown()).toEqual(['Write the rune file']))
  click('done')
  click('add')
  // One write, and both hear it: the resource of re-runes and the query of torioki.
  await vi.waitFor(() => expect(shown()).toEqual(['Read it from a component', 'Ship it']))
  await vi.waitFor(() => expect(left()).toBe('2 to do'))
  stop()
})

it(`shows an answer as it comes in ${framework}`, async () => {
  const { start } = await import(`./${framework}/main.${framework === 'react' ? 'tsx' : 'ts'}`)
  const { chat } = await import('./api.ts')
  const element = document.body.appendChild(document.createElement('div'))
  const stop = await start(element)
  const text = () => element.querySelector('output')?.textContent ?? ''
  const click = (id: string) => element.querySelector<HTMLButtonElement>(`#${id}`)!.click()

  await vi.waitFor(() => expect(element.querySelector('#ask')).not.toBeNull())
  click('ask')
  // The answer never ends by itself: what is shown of it came in parts.
  await vi.waitFor(() => expect(text()).toContain('1 2 3 '))
  const early = text()
  await vi.waitFor(() => expect(text().length).toBeGreaterThan(early.length))

  click('stop')
  await vi.waitFor(() => expect(chat.left).toBe(1))
  const kept = text()
  await new Promise((resolve) => setTimeout(resolve, 30))
  expect(text()).toBe(kept)

  // The stream is of a module: React ends it with its last reader, Vue and Angular do not.
  if (framework === 'react') {
    click('ask')
    // Another run: `current` starts again, and has parts of its own.
    await vi.waitFor(() => expect(text()).not.toBe(kept))
    await vi.waitFor(() => expect(text()).toContain('1 2 3 '))
    stop()
    await vi.waitFor(() => expect(chat.left).toBe(2))
  } else stop()
})
