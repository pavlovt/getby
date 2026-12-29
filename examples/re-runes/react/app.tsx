import { add, filter, todos } from './todos.rune.ts'

export function Todos() {
  return (
    <>
      <button type="button" id="done" onClick={() => (filter.done = !filter.done)}>
        Done
      </button>
      <button type="button" id="add" onClick={() => add.run('Ship it')}>
        Add
      </button>
      <ul>
        {todos.current?.map((todo) => (
          <li key={todo.title}>{todo.title}</li>
        ))}
      </ul>
    </>
  )
}
