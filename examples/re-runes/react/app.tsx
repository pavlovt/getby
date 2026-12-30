import { add, answer, filter, open, todos } from './todos.rune.ts'

export function Todos() {
  return (
    <>
      <button type="button" id="done" onClick={() => (filter.done = !filter.done)}>
        Done
      </button>
      <button type="button" id="add" onClick={() => add.run('Ship it')}>
        Add
      </button>
      <button type="button" id="ask" onClick={() => answer.run('Count')}>
        Ask
      </button>
      <button type="button" id="stop" onClick={answer.stop}>
        Stop
      </button>
      <output>{answer.current}</output>
      <p id="open">{open.current?.length ?? 0} to do</p>
      <ul>
        {todos.current.map((todo) => (
          <li key={todo.title}>{todo.title}</li>
        ))}
      </ul>
    </>
  )
}
