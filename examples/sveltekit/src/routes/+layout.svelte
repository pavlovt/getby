<script lang="ts">
  import { refreshAll } from '$app/navigation'
  import { api } from '#lib/api'

  let { data, children } = $props()
  let name = $state('')
  let ready = $state(false)
  $effect(() => {
    ready = true
  })

  // A visitor who comes or goes sees nothing of the one before.
  async function changed() {
    await api.invalidate()
    await refreshAll()
  }

  async function signIn(event: SubmitEvent) {
    event.preventDefault()
    await api.post('/api/sign-in', { name })
    await changed()
  }

  async function signOut() {
    await api.post('/api/sign-out')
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
