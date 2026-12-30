import { afterNextRender, Component, computed, inject, signal } from '@angular/core'
import { action, query } from 'getby.js/angular'
import { api, type Visitor } from './api'
import { ChatPage } from './chat-page'
import { ListPage } from './list-page'
import { Router } from './router'
import { TodoPage } from './todo-page'

@Component({
  selector: 'app-root',
  imports: [ChatPage, ListPage, TodoPage],
  template: `
    <main [attr.data-ready]="ready()">
      @if (user(); as user) {
        <header>
          <span>Signed in as {{ user.name }}</span>
          {{ ' ' }}
          <button type="button" [disabled]="signOut.pending" (click)="signOut.run()">Sign out</button>
        </header>
        @if (router.path() === '/chat') {
          <app-chat-page />
        } @else if (id(); as id) {
          <app-todo-page [id]="id" />
        } @else {
          <app-list-page />
        }
      } @else {
        <form (submit)="submit($event)">
          <label>Name <input name="name" required /></label>
          {{ ' ' }}
          <button type="submit" [disabled]="signIn.pending">Sign in</button>
        </form>
      }
    </main>
  `,
})
export class App {
  readonly router = inject(Router)

  // A `401` is a failure: nobody is signed in. The answer before stays beside it, so the error is asked first.
  readonly me = query<Visitor>(api, () => '/api/me')
  readonly user = computed(() => (this.me.error ? undefined : this.me.current))
  readonly id = computed(() => this.router.path().match(/^\/todos\/(\d+)$/)?.[1])

  // The HTML of the server can be read before it can be used.
  private readonly taken = signal(false)
  readonly ready = computed(
    () => this.taken() && (this.me.current !== undefined || this.me.error !== undefined),
  )

  // A visitor who comes or goes sees nothing of the one before: everything is dropped, and `me` asks again.
  readonly signIn = action(api, async (name: string) => {
    await api.post('/api/sign-in', { name })
    await api.invalidate()
  })
  readonly signOut = action(api, async () => {
    await api.post('/api/sign-out')
    await api.invalidate()
  })

  constructor() {
    afterNextRender(() => this.taken.set(true))
  }

  submit(event: Event): void {
    event.preventDefault()
    void this.signIn.run(String(new FormData(event.target as HTMLFormElement).get('name')))
  }
}
