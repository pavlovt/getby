<script setup lang="ts">
import { readEvents } from 'torioki'
import { ref } from 'vue'
import { stream } from 'torioki/vue'
import { api } from './api.ts'
import Link from './Link.vue'

const message = ref('')
// The messages of the conversation are the app's own state.
const turns = ref<{ question: string; answer: string }[]>([])
const answer = stream(
  api,
  async (message: string, signal) =>
    readEvents(await api.post<ReadableStream<Uint8Array>>('/api/chat', { message }, { signal })),
  { initial: '', reduce: (text, event) => text + JSON.parse(event.data).text },
)

// A new question ends the run before, which then gives what had come of it.
async function send() {
  const question = message.value
  const text = await answer.run(question)
  if (text) turns.value.push({ question, answer: text })
}
</script>

<template>
  <Link href="/">Back</Link>
  <ul aria-label="Messages">
    <li v-for="(turn, index) in turns" :key="index">{{ turn.question }}: {{ turn.answer }}</li>
  </ul>
  <output aria-label="Answer">{{ answer.current }}</output>
  <p v-if="answer.error" role="alert">{{ String(answer.error) }}</p>
  <form @submit.prevent="send">
    <label>Message <input v-model="message" required /></label>
    {{ ' ' }}
    <button type="submit">Send</button>
    {{ ' ' }}
    <button type="button" :disabled="!answer.pending" @click="answer.stop()">Stop</button>
  </form>
</template>
