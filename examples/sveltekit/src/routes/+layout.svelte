<script lang="ts">
  import { untrack } from 'svelte'
  import { pageClient } from 'getby.js/sveltekit'
  import { refreshAll } from '$app/navigation'
  import { page } from '$app/state'
  import { api } from '#lib/api.ts'

  let { data, children } = $props()
  let name = $state('')
  let ready = $state(false)
  $effect(() => {
    ready = true
  })

  // `api` in the browser. On the server, a client of this render's own, which the pages read.
  const client = pageClient(
    api,
    untrack(() => page.url),
  )

  // A visitor who comes or goes sees nothing of the one before.
  async function changed() {
    await client.invalidate()
    await refreshAll()
  }

  async function signIn(event: SubmitEvent) {
    event.preventDefault()
    await client.post('/api/sign-in', { name })
    await changed()
  }

  async function signOut() {
    await client.post('/api/sign-out')
    await changed()
  }
</script>

<main data-ready={ready}>
  {#if data.user}
    <header>
      <span>Signed in as {data.user.name}</span>
      <button onclick={signOut}>Sign out</button>
    </header>
    {@render children()}
  {:else}
    <form onsubmit={signIn}>
      <label>Name <input bind:value={name} required /></label>
      <button>Sign in</button>
    </form>
  {/if}
</main>
