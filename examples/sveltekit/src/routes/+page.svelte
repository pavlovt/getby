<script lang="ts">
  import { followChanges } from 'getby.js/browser'
  import { untrack } from 'svelte'
  import { query } from 'getby.js/svelte'
  import { useClient } from 'getby.js/sveltekit'
  import type { Todo } from '#lib/api.ts'

  let { data } = $props()
  let status = $state<'all' | 'open'>('all')
  let title = $state('')

  // What `load` fetched: for the HTML, for taking the page over, and after every new `load`.
  const api = useClient()
  api.hydrate(untrack(() => data.answers))
  $effect.pre(() => {
    const answers = data.answers
    untrack(() => api.hydrate(answers))
  })

  const todos = query<Todo[]>(api, () => ({ url: '/api/todos', query: { status } }), {
    keepPrevious: true,
  })

  // Somebody added or changed a todo, in this tab or another.
  $effect(() => followChanges(api, '/api/changes', { drops: '/api/todos', writeId: ({ data }) => JSON.parse(data).write }))

  async function add(event: SubmitEvent) {
    event.preventDefault()
    await api.post('/api/todos', { title })
    title = ''
  }
</script>

<label>
  Show
  <select bind:value={status}>
    <option value="all">All</option>
    <option value="open">Open</option>
  </select>
</label>

<ul aria-label="Todos">
  {#each todos.current ?? [] as todo (todo.id)}
    <li><a href="/todos/{todo.id}">{todo.title}</a> {todo.done ? '(done)' : ''}</li>
  {:else}
    <li>{todos.loading ? 'Loading' : 'Nothing yet'}</li>
  {/each}
</ul>

<form onsubmit={add}>
  <label>New todo <input bind:value={title} required /></label>
  <button>Add</button>
</form>
