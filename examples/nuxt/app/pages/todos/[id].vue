<script setup lang="ts">
import api, { type Todo } from '../../torioki.ts'

// Read once: the page of another `id` is another component.
const id = String(useRoute().params.id)
// The address is the visitor's: `params` makes one part of the path of it, whatever it holds.
const todo = query<Todo>(api, () => ({ url: '/api/todos/{id}', params: { id } }))

// Shown at once, and put back if the server refuses. The write drops the path, so the server has the last word.
const toggle = () => {
  const done = !todo.current?.done
  todo
    .change(
      (old) => old && { ...old, done: !old.done },
      () => api.patch('/api/todos/{id}', { done }, { params: { id } }),
    )
    .catch(() => {})
}
</script>

<template>
  <NuxtLink to="/">Back</NuxtLink>
  <div v-if="todo.current">
    <h1>{{ todo.current.title }}</h1>
    <p>Status: {{ todo.current.done ? 'Done' : 'Open' }}</p>
    <button type="button" @click="toggle">{{ todo.current.done ? 'Mark open' : 'Mark done' }}</button>
  </div>
  <p v-else>{{ todo.error ? 'Not found' : 'Loading' }}</p>
</template>
