import { createApp, defineComponent, h } from 'vue'
import { add, answer, filter, open, todos } from './todos.rune.ts'

const Todos = defineComponent({
  render: () => [
    h('button', { id: 'done', onClick: () => (filter.done = !filter.done) }, 'Done'),
    h('button', { id: 'add', onClick: () => add.run('Ship it') }, 'Add'),
    h('button', { id: 'ask', onClick: () => answer.run('Count') }, 'Ask'),
    h('button', { id: 'stop', onClick: () => answer.stop() }, 'Stop'),
    h('output', answer.current),
    h('p', { id: 'open' }, `${open.current?.length ?? 0} to do`),
    h(
      'ul',
      todos.current.map((todo) => h('li', { key: todo.title }, todo.title)),
    ),
  ],
})

export function start(element: Element) {
  const app = createApp(Todos)
  app.mount(element)
  return () => app.unmount()
}
