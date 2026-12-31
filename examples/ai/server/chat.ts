/**
 * Routes that call a language model, with torioki between the server and the model: a chat that
 * streams, a summary that is kept for everyone, and an advice that is kept for each user. The key
 * of the model stays on the server, and a page calls these routes. `examples/api` mounts them.
 */

import { createClient, readEvents, ToriokiError } from 'getby.js'
import { Controller, Get, type Input, Post, Sse, ssePing, TooManyRequestsException } from 'hinojs'
import { memoryStore } from 'hinojs/cache'
import { ApiExcludeController } from 'hinojs/openapi'
import type { Context } from 'hono'
import { z } from 'zod'
import { Caller } from '../../api/src/caller.ts'
import { type Completion, fakeModel } from '../model/model.ts'

/** The model, which is not one: no key and no network. */
export const model = fakeModel()

const service = {
  baseURL: 'https://model.test',
  fetch: model.request,
  headers: { authorization: 'Bearer the-key-of-the-service' },
  // Without it, a call that is not kept drops the kept answers of its path.
  invalidates: false,
} as const

/** For the chat: no retry, so that a busy model is said to the user at once. */
const chat = createClient(service)

/** For what is kept, in a store of Hino. A route says whose each answer is. */
const kept = createClient({
  ...service,
  retry: { attempts: 2, methods: ['POST'], statuses: [429, 500, 502, 503, 504, 529] },
  cache: { store: memoryStore(), staleTime: 3_600_000 },
})

const asked = (content: string, system?: string) => ({
  model: 'fake',
  messages: [...(system ? [{ role: 'system', content: system }] : []), { role: 'user', content }],
})

const textOf = (answer: Completion) => answer.choices[0]?.message.content ?? ''

const chatInput = { body: z.object({ message: z.string().min(1).max(2000) }) }
const summaryInput = { body: z.object({ text: z.string().min(1).max(10_000) }) }
const adviceInput = { body: z.object({ question: z.string().min(1).max(2000) }) }
const callsInput = { query: z.object({ message: z.string() }) }

@ApiExcludeController()
@Controller()
export class ModelController {
  /** The answer in pieces. The model is called only while somebody reads it. */
  @Post('chat', chatInput)
  @Sse()
  async *chat({ body, signal }: Input<typeof chatInput>) {
    let answer: ReadableStream<Uint8Array>
    try {
      const request = { ...asked(body.message), stream: true }
      // The reader's signal goes with the call: who leaves ends the call to the model.
      answer = await chat.post<ReadableStream<Uint8Array>>('/v1/chat/completions', request, { signal })
    } catch (error) {
      // Nothing was sent yet, so the status can still say it.
      if (error instanceof ToriokiError && (error.status === 429 || error.status === 529)) {
        throw new TooManyRequestsException('The model is busy. Try again.')
      }
      throw error
    }
    // The headers go out now, not with the first word.
    yield ssePing
    for await (const { data } of readEvents(answer)) {
      if (data === '[DONE]') return
      const text: string | undefined = JSON.parse(data).choices[0]?.delta.content
      if (text) yield { text }
    }
  }

  /** The same for everyone who asks it of the same text: the answer depends on nothing else. */
  @Post('summary', summaryInput)
  async summary({ body }: Input<typeof summaryInput>): Promise<{ summary: string }> {
    const answer = await kept.post<Completion>('/v1/chat/completions', asked(`Sum up: ${body.text}`), {
      cache: { scope: 'service' },
    })
    return { summary: textOf(answer) }
  }

  /**
   * Kept for each user. A provider would add what it knows of them, which the body does not show:
   * so the user is the `scope`, and two who ask the same never share an answer.
   */
  @Post('advice', adviceInput)
  async advice({ body }: Input<typeof adviceInput>, c: Context): Promise<{ advice: string }> {
    const answer = await kept.post<Completion>(
      '/v1/chat/completions',
      asked(body.question, 'Advise this user.'),
      { cache: { scope: Caller.get(c) } },
    )
    return { advice: textOf(answer) }
  }

  /** For the tests of the pages: how often the model got a message, and whether its reader left. */
  @Get('chat/calls', callsInput)
  calls({ query }: Input<typeof callsInput>): { asked: number; left: boolean } {
    const found = model.calls.filter((call) => call.body.messages?.at(-1)?.content === query.message)
    return { asked: found.length, left: found.at(-1)?.left ?? false }
  }
}
