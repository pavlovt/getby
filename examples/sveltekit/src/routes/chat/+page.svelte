<script lang="ts">
  import { readEvents } from 'torioki'
  import { stream } from 'torioki/svelte'
  import { useClient } from 'torioki/sveltekit'

  const api = useClient()
  let message = $state('')
  // The messages of the conversation are the app's own state.
  const turns = $state<{ question: string; answer: string }[]>([])
  const answer = stream(
    api,
    async (message: string, signal) =>
      readEvents(await api.post<ReadableStream<Uint8Array>>('/api/chat', { message }, { signal })),
    { initial: '', reduce: (text, event) => text + JSON.parse(event.data).text },
  )

  // A new question ends the run before, which then gives what had come of it.
  async function send(event: SubmitEvent) {
    event.preventDefault()
    const question = message
    const text = await answer.run(question)
    if (text) turns.push({ question, answer: text })
  }
</script>

<a href="/">Back</a>

<ul aria-label="Messages">
  {#each turns as turn}
    <li>{turn.question}: {turn.answer}</li>
  {/each}
</ul>

<output aria-label="Answer">{answer.current}</output>

{#if answer.error}
  <p role="alert">{String(answer.error)}</p>
{/if}

<form onsubmit={send}>
  <label>Message <input bind:value={message} required /></label>
  <button>Send</button>
  <button type="button" disabled={!answer.pending} onclick={answer.stop}>Stop</button>
</form>
