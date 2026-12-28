<script lang="ts">
  import { page } from '$app/state'
  import { query } from 'torioki/svelte'
  import { api, type Todo } from '#lib/api'

  const todo = query<Todo>(api, () => `/api/todos/${page.params.id}`)

  async function toggle() {
    await api.patch(`/api/todos/${page.params.id}`, { done: !todo.current!.done })
  }
</script>

<a href="/">Back</a>
{#if todo.current}
  <h1>{todo.current.title}</h1>
  <p>Status: {todo.current.done ? 'Done' : 'Open'}</p>
  <button onclick={toggle}>{todo.current.done ? 'Mark open' : 'Mark done'}</button>
{:else if todo.error}
  <p role="alert">Not found</p>
{:else}
  <p>Loading</p>
{/if}
