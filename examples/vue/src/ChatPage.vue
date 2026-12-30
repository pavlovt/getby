<script setup lang="ts">
import { readEvents } from 'getby.js'
import { ref } from 'vue'
import { stream } from 'getby.js/vue'
import { api } from './api.ts'
import Link from './Link.vue'

const message = ref('')
// The messages of the conversation are the app's own state.
const turns = ref<{ question: string; answer: string }[]>([])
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
async function send() {
  const question = message.value
  const result = await answer.run(question)
  if (result.end === 'done') turns.value.push({ question, answer: result.value })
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
