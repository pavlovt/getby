<script lang="ts">
  import { readEvents } from 'getby.js'
  import { stream } from 'getby.js/svelte'
  import { useClient } from 'getby.js/sveltekit'

  const api = useClient()
  let message = $state('')
  // The messages of the conversation are the app's own state.
  const turns = $state<{ question: string; answer: string }[]>([])
  const answer = stream(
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
  async function send(event: SubmitEvent) {
    event.preventDefault()
    const question = message
    const result = await answer.run(question)
    if (result.end === 'done') turns.push({ question, answer: result.value })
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
