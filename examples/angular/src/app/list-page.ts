import { afterNextRender, Component, computed, DestroyRef, inject, signal } from '@angular/core'
import { action, query } from 'getby.js/angular'
import { followChanges } from 'getby.js/browser'
import { api, type Todo } from './api'
import { Link } from './link'

@Component({
  selector: 'app-list-page',
  imports: [Link],
  template: `
    <label>
      Show
      <select (change)="status.set($any($event.target).value)">
        <option value="all">All</option>
        <option value="open">Open</option>
      </select>
    </label>
    <ul aria-label="Todos">
      @for (todo of list(); track todo.id) {
        <li><app-link [href]="'/todos/' + todo.id">{{ todo.title }}</app-link>{{ todo.done ? ' (done)' : '' }}</li>
      } @empty {
        <li>{{ todos.loading ? 'Loading' : 'Nothing yet' }}</li>
      }
    </ul>
    <form (submit)="submit($event)">
      <label>New todo <input [value]="title()" (input)="title.set($any($event.target).value)" required /></label>
      {{ ' ' }}
      <button type="submit" [disabled]="add.pending">Add</button>
    </form>
  `,
})
export class ListPage {
  readonly status = signal('all')
  readonly title = signal('')

  // The source reads `status`, so another choice is another source.
  readonly todos = query<Todo[]>(api, () => ({ url: '/api/todos', query: { status: this.status() } }), {
    keepPrevious: true,
  })
  readonly list = computed(() => this.todos.current ?? [])

  // The write drops the lists, and the query loads its own again.
  readonly add = action(api, async (text: string) => {
    await api.post('/api/todos', { title: text })
    this.title.set('')
  })

  constructor() {
    const owner = inject(DestroyRef)
    // Somebody added or changed a todo, in this tab or another.
    afterNextRender(() => {
      owner.onDestroy(
        followChanges(api, '/api/changes', {
          drops: '/api/todos',
          writeId: ({ data }) => JSON.parse(data).write,
        }),
      )
    })
  }

  submit(event: Event): void {
    event.preventDefault()
    void this.add.run(this.title())
  }
}
