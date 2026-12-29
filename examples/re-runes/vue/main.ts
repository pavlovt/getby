import { createApp, defineComponent, h } from 'vue'
import { add, filter, todos } from './todos.rune.ts'

const Todos = defineComponent({
  render: () => [
    h('button', { id: 'done', onClick: () => (filter.done = !filter.done) }, 'Done'),
    h('button', { id: 'add', onClick: () => add.run('Ship it') }, 'Add'),
    h(
      'ul',
      todos.current?.map((todo) => h('li', { key: todo.title }, todo.title)),
    ),
  ],
})

export function start(element: Element) {
  const app = createApp(Todos)
  app.mount(element)
  return () => app.unmount()
}
