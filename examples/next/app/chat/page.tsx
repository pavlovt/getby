'use client'

import { readEvents } from 'getby.js'
import { useStream } from 'getby.js/react'
import Link from 'next/link'
import { useState } from 'react'
import { api } from '../../lib/api.ts'

export default function ChatPage() {
  const [message, setMessage] = useState('')
  // The messages of the conversation are the app's own state.
  const [turns, setTurns] = useState<{ question: string; answer: string }[]>([])
  const answer = useStream(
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
  const send = async (question: string) => {
    const result = await answer.run(question)
    if (result.end === 'done') setTurns((before) => [...before, { question, answer: result.value }])
  }

  return (
    <>
      <Link href="/">Back</Link>
      <ul aria-label="Messages">
        {turns.map((turn, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the list only grows at its end.
          <li key={index}>
            {turn.question}: {turn.answer}
          </li>
        ))}
      </ul>
      <output aria-label="Answer">{answer.current}</output>
      {answer.error !== undefined && <p role="alert">{String(answer.error)}</p>}
      <form
        onSubmit={(event) => {
          event.preventDefault()
          void send(message)
        }}
      >
        <label>
          Message <input required value={message} onChange={(event) => setMessage(event.target.value)} />
        </label>{' '}
        <button type="submit">Send</button>{' '}
        <button type="button" disabled={!answer.pending} onClick={answer.stop}>
          Stop
        </button>
      </form>
    </>
  )
}
