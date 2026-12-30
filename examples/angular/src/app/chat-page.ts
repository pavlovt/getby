import { Component, signal } from '@angular/core'
import { readEvents } from 'getby.js'
import { stream } from 'getby.js/angular'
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
    {
      initial: '',
      reduce: (text, event) => {
        // A failure in the middle comes as an event named `error`: thrown here, it ends the run as failed.
        if (event.event === 'error') throw new Error(JSON.parse(event.data).title)
        return text + JSON.parse(event.data).text
      },
    },
  )

  // Only a whole answer is a turn: a run that was stopped, replaced or cut says so, with what had come.
  async submit(event: Event): Promise<void> {
    event.preventDefault()
    const question = this.message()
    const result = await this.answer.run(question)
    if (result.end === 'done') this.turns.update((turns) => [...turns, { question, answer: result.value }])
  }
}
