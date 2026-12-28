/**
 * A language model that is not one, so that the examples run with no key and no network. It is a
 * plain Hono app that speaks OpenAI's, Anthropic's and Ollama's way, given to a client as `fetch`.
 * The answer is made from the last message, with no chance and no clock. Words in that message
 * make it misbehave:
 *
 *   [429]  [429 x2]     it is rate limited the first time, or twice, and says how long to wait
 *   [529]  [529 x2]     it is overloaded (Anthropic's status)
 *   [cut]               the connection is lost in the middle
 *   [slow]              it takes a while between the words
 *   [tool name {json}]  it asks for a tool, one at a time when there are several
 */
import { type Context, Hono } from 'hono'

export interface Message {
  role: string
  content: unknown
}

export interface Call {
  path: string
  body: { model: string; messages?: Message[]; input?: unknown; stream?: boolean }
  headers: Record<string, string>
  /** Whether a client left before the answer was at its end. */
  left: boolean
}

export interface Completion {
  id: string
  model: string
  choices: {
    index: number
    finish_reason: string
    message: {
      role: 'assistant'
      content: string | null
      tool_calls?: { id: string; type: 'function'; function: { name: string; arguments: string } }[]
    }
  }[]
  usage: { prompt_tokens: number; completion_tokens: number; total_tokens: number }
}

const PAUSE = 30

const wordsOf = (text: string) => text.match(/\s*\S+/g) ?? []

/** The text of a message, which may be a string or a list of blocks. */
function textOf(message: Message | undefined): string {
  const content = message?.content
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((block: { text?: string; content?: unknown }) => block.text ?? textOfResult(block))
    .join('')
}

const textOfResult = (block: { content?: unknown }) =>
  typeof block.content === 'string' ? block.content : textOf({ role: '', content: block.content })

const isResult = (message: Message) =>
  message.role === 'tool' ||
  (Array.isArray(message.content) &&
    message.content.some((block: { type?: string }) => block.type === 'tool_result'))

interface Plan {
  text: string
  tool: { name: string; args: string } | undefined
  /** The message that says what to do. */
  asked: string
}

/** What to answer to a conversation: a tool it still has to ask for, or words. */
function answerTo(messages: Message[]): Plan {
  const from = messages.findLastIndex((message) => message.role === 'user' && !isResult(message))
  const asked = textOf(messages[from])
  const results = messages.slice(from + 1).filter(isResult)
  const tools = [...asked.matchAll(/\[tool (\w+)(?: (\{[^}]*\}))?\]/g)]
  const next = tools[results.length]
  if (next) return { text: '', tool: { name: next[1]!, args: next[2] ?? '{}' }, asked }
  if (results.length > 0) {
    return { text: `The tool said: ${textOf(results.at(-1))}`, tool: undefined, asked }
  }
  return { text: `You said: ${asked.replace(/\s*\[[^\]]*\]/g, '')}`, tool: undefined, asked }
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

export function fakeModel() {
  const calls: Call[] = []
  const failures = new Map<string, number>()
  let made = 0

  /** The `429` or `529` that the message asks for, as long as it asks for more of them. */
  function failure(c: Context, asked: string): Response | undefined {
    const [, status, times] = asked.match(/\[(429|529)(?: x(\d+))?\]/) ?? []
    if (!status) return undefined
    const key = `${c.req.path} ${asked}`
    const before = failures.get(key) ?? 0
    if (before >= Number(times ?? 1)) return undefined
    failures.set(key, before + 1)
    const type = status === '429' ? 'rate_limit_error' : 'overloaded_error'
    return new Response(JSON.stringify({ type: 'error', error: { type, message: type } }), {
      status: Number(status),
      headers: { 'content-type': 'application/json', 'retry-after-ms': '30' },
    })
  }

  /** The words one at a time, each made into a piece of the wire format. */
  function stream(
    c: Context,
    call: Call,
    asked: string,
    parts: { before: string[]; word: (word: string) => string; after: string[] },
    words: string[],
    type: string,
  ): Response {
    const slow = asked.includes('[slow]') ? PAUSE : 0
    const cut = asked.includes('[cut]')
    const encoder = new TextEncoder()
    const pieces = [...parts.before, ...words.map(parts.word), ...parts.after]
    const signal = c.req.raw.signal
    let at = 0
    let done = false
    const left = () => {
      if (!done) call.left = true
      done = true
    }
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        signal.addEventListener('abort', () => {
          if (done) return
          left()
          controller.error(signal.reason)
        })
      },
      async pull(controller) {
        if (slow && at >= parts.before.length) await wait(slow)
        if (done) return
        if (cut && at >= parts.before.length + 2) {
          done = true
          controller.error(new TypeError('terminated'))
          return
        }
        const piece = pieces[at++]
        if (piece === undefined) {
          done = true
          controller.close()
        } else controller.enqueue(encoder.encode(piece))
      },
      cancel: left,
    })
    return new Response(body, { headers: { 'content-type': type } })
  }

  const data = (value: unknown) => `data: ${JSON.stringify(value)}\n\n`
  const named = (value: { type: string } & Record<string, unknown>) => `event: ${value.type}\n${data(value)}`
  const count = (messages: Message[]) => messages.reduce((sum, m) => sum + wordsOf(textOf(m)).length, 0)

  const app = new Hono<{ Variables: { call: Call } }>()

  app.use(async (c, next) => {
    const body = await c.req.json<Call['body']>()
    const call: Call = { path: c.req.path, body, headers: Object.fromEntries(c.req.raw.headers), left: false }
    calls.push(call)
    c.set('call', call)
    await next()
  })

  app.post('/v1/chat/completions', async (c) => {
    const call = c.get('call')
    const { model, messages = [] } = call.body
    const plan = answerTo(messages)
    const failed = failure(c, plan.asked)
    if (failed) return failed
    const id = `chatcmpl-${++made}`
    const words = wordsOf(plan.text)
    const usage = {
      prompt_tokens: count(messages),
      completion_tokens: words.length,
      total_tokens: count(messages) + words.length,
    }
    const tool_calls = plan.tool && [
      { id: `call_${made}`, type: 'function', function: { name: plan.tool.name, arguments: plan.tool.args } },
    ]
    if (call.body.stream) {
      const chunk = (delta: object, finish_reason: string | null = null) =>
        data({
          id,
          object: 'chat.completion.chunk',
          created: 0,
          model,
          choices: [{ index: 0, delta, finish_reason }],
        })
      return stream(
        c,
        call,
        plan.asked,
        {
          before: [chunk({ role: 'assistant', content: '' })],
          word: (content) => chunk({ content }),
          after: [chunk({}, 'stop'), 'data: [DONE]\n\n'],
        },
        words,
        'text/event-stream',
      )
    }
    if (plan.asked.includes('[slow]')) await wait(PAUSE)
    return c.json({
      id,
      object: 'chat.completion',
      created: 0,
      model,
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content: tool_calls ? null : plan.text, tool_calls },
          finish_reason: tool_calls ? 'tool_calls' : 'stop',
        },
      ],
      usage,
    })
  })

  app.post('/v1/embeddings', (c) => {
    const { model, input } = c.get('call').body
    const texts = (Array.isArray(input) ? input : [input]) as string[]
    const failed = failure(c, texts.join(' '))
    if (failed) return failed
    // The OpenAI SDK asks for base64 unless it is told otherwise.
    const format = (c.get('call').body as { encoding_format?: string }).encoding_format
    const vector = (text: string) => {
      const numbers = [text.length, wordsOf(text).length, 1]
      if (format !== 'base64') return numbers
      return Buffer.from(new Float32Array(numbers).buffer).toString('base64')
    }
    const tokens = texts.reduce((sum, text) => sum + wordsOf(text).length, 0)
    return c.json({
      object: 'list',
      model,
      data: texts.map((text, index) => ({ object: 'embedding', index, embedding: vector(text) })),
      usage: { prompt_tokens: tokens, total_tokens: tokens },
    })
  })

  app.post('/v1/messages', (c) => {
    const call = c.get('call')
    const { model, messages = [] } = call.body
    const plan = answerTo(messages)
    const failed = failure(c, plan.asked)
    if (failed) return failed
    const id = `msg_${++made}`
    const words = wordsOf(plan.text)
    const usage = { input_tokens: count(messages), output_tokens: words.length }
    const message = { id, type: 'message', role: 'assistant', model, stop_sequence: null }
    if (call.body.stream) {
      return stream(
        c,
        call,
        plan.asked,
        {
          before: [
            named({
              type: 'message_start',
              message: { ...message, content: [], stop_reason: null, usage: { ...usage, output_tokens: 0 } },
            }),
            named({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }),
          ],
          word: (text) =>
            named({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }),
          after: [
            named({ type: 'content_block_stop', index: 0 }),
            named({ type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage }),
            named({ type: 'message_stop' }),
          ],
        },
        words,
        'text/event-stream',
      )
    }
    const content = plan.tool
      ? [{ type: 'tool_use', id: `toolu_${made}`, name: plan.tool.name, input: JSON.parse(plan.tool.args) }]
      : [{ type: 'text', text: plan.text }]
    return c.json({ ...message, content, stop_reason: plan.tool ? 'tool_use' : 'end_turn', usage })
  })

  // Lines of JSON, as Ollama.
  app.post('/api/chat', (c) => {
    const call = c.get('call')
    const { model, messages = [] } = call.body
    const plan = answerTo(messages)
    const failed = failure(c, plan.asked)
    if (failed) return failed
    const words = wordsOf(plan.text)
    const line = (content: string, done: boolean) =>
      `${JSON.stringify({ model, message: { role: 'assistant', content }, done })}\n`
    if (call.body.stream === false)
      return c.json({ model, message: { role: 'assistant', content: plan.text }, done: true })
    return stream(
      c,
      call,
      plan.asked,
      { before: [], word: (word) => line(word, false), after: [line('', true)] },
      words,
      'application/x-ndjson',
    )
  })

  /** The `fetch` of a client or of an SDK: no port is opened. */
  async function request(input: string | URL | Request, init?: RequestInit): Promise<Response> {
    const made = new Request(input, init)
    const { signal } = made
    signal.throwIfAborted()
    const answer = app.fetch(made)
    return new Promise((resolve, reject) => {
      const abort = () => reject(signal.reason)
      signal.addEventListener('abort', abort, { once: true })
      Promise.resolve(answer)
        .then(resolve, reject)
        .finally(() => signal.removeEventListener('abort', abort))
    })
  }

  return { request, calls }
}
