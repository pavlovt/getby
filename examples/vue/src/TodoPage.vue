<script setup lang="ts">
import { query } from 'getby.js/vue'
import { api, type Todo } from './api.ts'
import Link from './Link.vue'

const props = defineProps<{ id: string }>()

const todo = query<Todo>(api, () => `/api/todos/${props.id}`)

// Shown at once, and put back if the server refuses. The write drops the path, so the server has the last word.
const toggle = () => {
  const done = !todo.current?.done
  todo
    .change(
      (old) => old && { ...old, done: !old.done },
      () => api.patch(`/api/todos/${props.id}`, { done }),
    )
    .catch(() => {})
}
</script>

<template>
  <Link href="/">Back</Link>
  <div v-if="todo.current">
    <h1>{{ todo.current.title }}</h1>
    <p>Status: {{ todo.current.done ? 'Done' : 'Open' }}</p>
    <button type="button" @click="toggle">{{ todo.current.done ? 'Mark open' : 'Mark done' }}</button>
  </div>
  <p v-else>{{ todo.error ? 'Not found' : 'Loading' }}</p>
</template>
