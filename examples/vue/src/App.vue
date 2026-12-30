<script setup lang="ts">
import { computed } from 'vue'
import { action, query } from 'getby.js/vue'
import { api, type Visitor } from './api.ts'
import ChatPage from './ChatPage.vue'
import ListPage from './ListPage.vue'
import TodoPage from './TodoPage.vue'
import { path } from './router.ts'

// A `401` is a failure: nobody is signed in. The answer before stays beside it, so the error is asked first.
const me = query<Visitor>(api, () => '/api/me')
const user = computed(() => (me.error ? undefined : me.current))
const id = computed(() => path.value.match(/^\/todos\/(\d+)$/)?.[1])

// A visitor who comes or goes sees nothing of the one before: everything is dropped, and `me` asks again.
const signIn = action(api, async (name: string) => {
  await api.post('/api/sign-in', { name })
  await api.invalidate()
})
const signOut = action(api, async () => {
  await api.post('/api/sign-out')
  await api.invalidate()
})

const submit = (event: Event) => {
  void signIn.run(String(new FormData(event.currentTarget as HTMLFormElement).get('name')))
}
</script>

<template>
  <main :data-ready="me.current !== undefined || me.error !== undefined">
    <template v-if="user">
      <header>
        <span>Signed in as {{ user.name }}</span>
        {{ ' ' }}
        <button type="button" :disabled="signOut.pending" @click="signOut.run()">Sign out</button>
      </header>
      <ChatPage v-if="path === '/chat'" />
      <TodoPage v-else-if="id" :id="id" />
      <ListPage v-else />
    </template>
    <form v-else @submit.prevent="submit">
      <label>Name <input name="name" required /></label>
      {{ ' ' }}
      <button type="submit" :disabled="signIn.pending">Sign in</button>
    </form>
  </main>
</template>
