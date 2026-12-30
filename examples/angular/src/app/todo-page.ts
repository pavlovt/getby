import { Component, input } from '@angular/core'
import { query } from 'getby.js/angular'
import { api, type Todo } from './api'
import { Link } from './link'

@Component({
  selector: 'app-todo-page',
  imports: [Link],
  template: `
    <app-link href="/">Back</app-link>
    @if (todo.current; as current) {
      <div>
        <h1>{{ current.title }}</h1>
        <p>Status: {{ current.done ? 'Done' : 'Open' }}</p>
        <button type="button" (click)="toggle()">{{ current.done ? 'Mark open' : 'Mark done' }}</button>
      </div>
    } @else {
      <p>{{ todo.error ? 'Not found' : 'Loading' }}</p>
    }
  `,
})
export class TodoPage {
  readonly id = input.required<string>()
  readonly todo = query<Todo>(api, () => `/api/todos/${this.id()}`)

  // Shown at once, and put back if the server refuses. The write drops the path, so the server has the last word.
  toggle(): void {
    const done = !this.todo.current?.done
    this.todo
      .change(
        (old) => old && { ...old, done: !old.done },
        () => api.patch(`/api/todos/${this.id()}`, { done }),
      )
      .catch(() => {})
  }
}
