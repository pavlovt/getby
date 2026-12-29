/** Each app, mounted on a page: what is shown follows the rune state and the writes. */
import { expect, it, vi } from 'vitest'

const framework = process.env.FRAMEWORK!

it(`shows the todos in ${framework}`, async () => {
  const { start } = await import(`./${framework}/main.${framework === 'react' ? 'tsx' : 'ts'}`)
  const element = document.body.appendChild(document.createElement('div'))
  const stop = await start(element)
  const shown = () => [...element.querySelectorAll('li')].map((li) => li.textContent?.trim())
  const click = (id: string) => element.querySelector<HTMLButtonElement>(`#${id}`)!.click()

  await vi.waitFor(() => expect(shown()).toEqual(['Read it from a component']))
  click('done')
  await vi.waitFor(() => expect(shown()).toEqual(['Write the rune file']))
  click('done')
  click('add')
  await vi.waitFor(() => expect(shown()).toEqual(['Read it from a component', 'Ship it']))
  stop()
})
