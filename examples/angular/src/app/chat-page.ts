import { Component, signal } from '@angular/core'
import { readEvents } from 'torioki'
import { stream } from 'torioki/angular'
import { api } from './api'
import { Link } from './link'

@Component({
  selector: 'app-chat-page',
  imports: [Link],
  template: `
    <app-link href="/">Back</app-link>
    <ul aria-label="Messages">
      @for (turn of turns(); track $index) {
        <li>{{ turn.question }}: {{ turn.answer }}</li>
      }
    </ul>
    <output aria-label="Answer">{{ answer.current }}</output>
    @if (answer.error) {
      <p role="alert">{{ String(answer.error) }}</p>
    }
    <form (submit)="submit($event)">
      <label>Message <input [value]="message()" (input)="message.set($any($event.target).value)" required /></label>
      {{ ' ' }}
      <button type="submit">Send</button>
      {{ ' ' }}
      <button type="button" [disabled]="!answer.pending" (click)="answer.stop()">Stop</button>
    </form>
  `,
})
export class ChatPage {
  readonly String = String
  readonly message = signal('')
  // The messages of the conversation are the app's own state.
  readonly turns = signal<{ question: string; answer: string }[]>([])
  readonly answer = stream(
    api,
    async (message: string, signal) =>
      readEvents(await api.post<ReadableStream<Uint8Array>>('/api/chat', { message }, { signal })),
    { initial: '', reduce: (text, event) => text + JSON.parse(event.data).text },
  )

  // A new question ends the run before, which then gives what had come of it.
  async submit(event: Event): Promise<void> {
    event.preventDefault()
    const question = this.message()
    const text = await this.answer.run(question)
    if (text) this.turns.update((turns) => [...turns, { question, answer: text }])
  }
}
