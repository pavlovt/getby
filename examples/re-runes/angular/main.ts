// The compiler of templates, for an app without a build step of Angular.
import '@angular/compiler'
import { Component, createComponent } from '@angular/core'
import { createApplication } from '@angular/platform-browser'
import { add, answer, filter, todos } from './todos.rune.ts'

const Todos = Component({
  selector: 'app-todos',
  template: `
    <button type="button" id="done" (click)="filter.done = !filter.done">Done</button>
    <button type="button" id="add" (click)="add.run('Ship it')">Add</button>
    <button type="button" id="ask" (click)="answer.run('Count')">Ask</button>
    <button type="button" id="stop" (click)="answer.stop()">Stop</button>
    <output>{{ answer.current }}</output>
    <ul>
      @for (todo of todos.current; track todo.title) {
        <li>{{ todo.title }}</li>
      }
    </ul>
  `,
})(
  class {
    readonly todos = todos
    readonly filter = filter
    readonly add = add
    readonly answer = answer
  },
)

export async function start(element: Element) {
  const app = await createApplication()
  const view = createComponent(Todos, { environmentInjector: app.injector, hostElement: element })
  app.attachView(view.hostView)
  return () => app.destroy()
}
