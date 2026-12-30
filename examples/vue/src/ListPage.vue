<script setup lang="ts">
import { followChanges } from 'getby.js/browser'
import { computed, onUnmounted, ref } from 'vue'
import { action, query } from 'getby.js/vue'
import { api, type Todo } from './api.ts'
import Link from './Link.vue'

const status = ref('all')
const title = ref('')

// The source reads `status`, so another choice is another source.
const todos = query<Todo[]>(api, () => ({ url: '/api/todos', query: { status: status.value } }), {
  keepPrevious: true,
})
const list = computed(() => todos.current ?? [])

// The write drops the lists, and the query loads its own again.
const add = action(api, async (text: string) => {
  await api.post('/api/todos', { title: text })
  title.value = ''
})

// Somebody added or changed a todo, in this tab or another.
onUnmounted(followChanges(api, '/api/changes', { drops: '/api/todos', writeId: ({ data }) => JSON.parse(data).write }))
</script>

<template>
  <label>
    Show
    <select v-model="status">
      <option value="all">All</option>
      <option value="open">Open</option>
    </select>
  </label>
  <ul aria-label="Todos">
    <li v-for="todo in list" :key="todo.id">
      <Link :href="`/todos/${todo.id}`">{{ todo.title }}</Link>{{ todo.done ? ' (done)' : '' }}
    </li>
    <li v-if="list.length === 0">{{ todos.loading ? 'Loading' : 'Nothing yet' }}</li>
  </ul>
  <form @submit.prevent="add.run(title)">
    <label>New todo <input v-model="title" required /></label>
    {{ ' ' }}
    <button type="submit" :disabled="add.pending">Add</button>
  </form>
</template>
