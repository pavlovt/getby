/**
 * `stream` apart from a framework: what `open` may do wrong, the types, and a stream that a module
 * makes on a server, where two visitors must not meet. The cases of every entry are in `contract.ts`.
 */

import { flushSync } from 'svelte'
import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest'
import { effectScope } from 'vue'
// @ts-expect-error: what a compiled component calls around its script. There is no page to mount one on.
import { effect_root, pop, push } from '../node_modules/svelte/src/internal/client/index.js'
import { createClient, readEvents, type ServerEvent } from '../src/index.js'
import { type CreateSubscriber, createHookStream, createStream, type Stream } from '../src/reactive.js'
import { stream as svelteStream } from '../src/svelte.js'
import { stream as vueStream } from '../src/vue.js'
import { chat } from './contract.js'

/** What a framework gives on a server: nothing is followed. */
const unfollowed: CreateSubscriber = () => () => {}
const stream = createStream(unfollowed)

/** A client of one visitor, as a browser has it. */
const own = () => createClient({ baseURL: 'http://test', cache: { shared: false } })

/** Parts that the test gives one by one, and whether the loop over them was left. */
function source<P>() {
  const waiting: ((step: IteratorResult<P>) => void)[] = []
  const state = { returned: false, signal: undefined as AbortSignal | undefined }
  const parts: AsyncIterable<P> = {
    [Symbol.asyncIterator]: () => ({
      next: () => new Promise<IteratorResult<P>>((resolve) => waiting.push(resolve)),
      return: async () => {
        state.returned = true
        return { done: true, value: undefined }
      },
    }),
  }
  const give = async (value: P) => {
    await vi.waitFor(() => expect(waiting.length).toBeGreaterThan(0), { interval: 1 })
    waiting.shift()!({ done: false, value })
  }
  const end = async () => {
    await vi.waitFor(() => expect(waiting.length).toBeGreaterThan(0), { interval: 1 })
    waiting.shift()!({ done: true, value: undefined })
  }
  return { parts, give, end, state }
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('stream, whatever `open` does', () => {
  it('stops a run whose `open` does nothing with the signal, and leaves its loop', async () => {
    const { parts, give, state } = source<string>()
    const answer = stream(own(), () => parts)
    const run = answer.run()
    await give('a')
    await vi.waitFor(() => expect(answer.current).toEqual(['a']), { interval: 1 })
    answer.stop()
    expect(await run).toEqual({ end: 'stopped', value: ['a'] })
    expect(state.returned).toBe(true)
    expect(answer).toMatchObject({ pending: false, error: undefined })
  })

  it('stops while `open` has not answered, and takes nothing of what comes later', async () => {
    let answerNow = (_: AsyncIterable<string>) => {}
    const { parts, give, state } = source<string>()
    const answer = stream(own(), () => new Promise<AsyncIterable<string>>((resolve) => (answerNow = resolve)))
    const run = answer.run()
    expect(answer.pending).toBe(true)
    answer.stop()
    expect(await run).toEqual({ end: 'stopped', value: [] })
    answerNow(parts)
    void give('late').catch(() => {})
    await tick()
    expect(answer).toMatchObject({ current: [], pending: false, error: undefined })
    // The answer that came after the stop is closed unread.
    expect(state.returned).toBe(true)
  })

  it('gives the signal that `stop` aborts, and aborts nothing at the end of a stream', async () => {
    const signals: AbortSignal[] = []
    const { parts, end } = source<string>()
    const answer = stream(own(), (_: string, signal) => {
      signals.push(signal)
      return parts
    })
    const run = answer.run('one')
    await end()
    await run
    expect(signals[0]!.aborted).toBe(false)
    const second = answer.run('two')
    answer.stop()
    await second
    expect(signals[1]!.aborted).toBe(true)
    // With no reason of its own: what a `catch` in `open` and a hook of the client get is an `AbortError`.
    expect((signals[1]!.reason as Error).name).toBe('AbortError')
  })

  it('has what `open` throws in `error`, also when it throws at once', async () => {
    const no = new Error('no')
    const answer = stream(own(), (): AsyncIterable<string> => {
      throw no
    })
    expect(await answer.run()).toEqual({ end: 'failed', value: [], error: no })
    expect(answer).toMatchObject({ current: [], pending: false, error: no })
  })

  it('has what `reduce` throws in `error`, keeps what came, and leaves the loop', async () => {
    const { parts, give, state } = source<number>()
    const answer = stream(own(), () => parts, {
      initial: 0,
      reduce: (sum, part) => {
        if (part < 0) throw new RangeError('negative')
        return sum + part
      },
    })
    const run = answer.run()
    await give(2)
    await give(-1)
    expect(await run).toMatchObject({ end: 'failed', value: 2 })
    expect(answer.current).toBe(2)
    expect(answer.error).toBeInstanceOf(RangeError)
    expect(state.returned).toBe(true)
  })

  it('does not show a failure of a run that a newer one ended', async () => {
    let fail = (_: unknown) => {}
    const second = source<string>()
    let n = 0
    const answer = stream(own(), (): AsyncIterable<string> | Promise<AsyncIterable<string>> =>
      n++ === 0 ? new Promise((_, reject) => (fail = reject)) : second.parts,
    )
    const first = answer.run()
    const next = answer.run()
    fail(new Error('of the first'))
    expect(await first).toEqual({ end: 'stopped', value: [] })
    expect(answer).toMatchObject({ pending: true, error: undefined })
    await second.give('b')
    await second.end()
    expect(await next).toEqual({ end: 'done', value: ['b'] })
    expect(answer.error).toBeUndefined()
  })

  it('leaves a list of the run before as it was', async () => {
    const one = source<string>()
    const two = source<string>()
    let n = 0
    const answer = stream(own(), () => (n++ === 0 ? one.parts : two.parts))
    const first = answer.run()
    await one.give('a')
    await one.end()
    const kept = (await first).value
    const second = answer.run()
    await two.give('b')
    await two.end()
    expect(await second).toEqual({ end: 'done', value: ['b'] })
    expect(kept).toEqual(['a'])
  })
})

describe('the types of stream', () => {
  it('takes the input from `open`, and the value from `initial` and `reduce`', () => {
    const api = own()
    const open = async (question: string, signal: AbortSignal) =>
      readEvents(await api.post('/chat', { question }, { signal }))
    const text = stream(api, open, {
      initial: '',
      reduce: (so, event) => so + (JSON.parse(event.data) as { text: string }).text,
    })
    expectTypeOf(text).toEqualTypeOf<Stream<string, string>>()
    expectTypeOf(text.run).parameter(0).toEqualTypeOf<string>()
    expectTypeOf(stream(api, open)).toEqualTypeOf<Stream<string, ServerEvent[]>>()
    expectTypeOf(stream(api, () => readEvents(new Response('')))).toEqualTypeOf<Stream<void, ServerEvent[]>>()
    expectTypeOf(
      createHookStream(api, open, { initial: 0, reduce: (n) => n + 1 }).snapshot().current,
    ).toBeNumber()
    // @ts-expect-error: with `reduce`, `initial` says what `current` is before the first part.
    void stream(api, open, { reduce: (so: string, event: ServerEvent) => so + event.data })
  })
})

describe.each([
  ['getby.js/reactive', stream],
  ['getby.js/svelte', svelteStream],
  ['getby.js/vue', vueStream],
])('a stream of a module on a server: %s', (_, make) => {
  /** The client of a module: outside a browser every visitor shares it. */
  const shared = () => createClient({ baseURL: 'http://test' })

  it('gives `run()` the value, and keeps none of it for the next visitor', async () => {
    const { parts, give, end } = source<string>()
    const answer = make(shared(), (_: string) => parts, {
      initial: '',
      reduce: (so, part: string) => so + part,
    })
    const run = answer.run('of ann')
    expect(answer.pending).toBe(false)
    await give('for ann')
    await tick()
    expect(answer.current).toBe('')
    await end()
    expect(await run).toEqual({ end: 'done', value: 'for ann' })
    expect(answer).toMatchObject({ current: '', pending: false, error: undefined })
  })

  it('keeps no failure, and gives it with what had come to the one who called', async () => {
    const answer = make(
      shared(),
      async function* (_: string) {
        yield 'half'
        throw new Error('cut')
      },
      { initial: '', reduce: (so, part: string) => so + part },
    )
    expect(await answer.run('of ann')).toEqual({ end: 'failed', value: 'half', error: new Error('cut') })
    expect(answer).toMatchObject({ current: '', pending: false, error: undefined })
  })

  it('lets the run of one visitor be: another run, a stop and a reset do not end it', async () => {
    const ann = source<string>()
    const bob = source<string>()
    const signals: AbortSignal[] = []
    const answer = make(shared(), (who: string, signal) => {
      signals.push(signal)
      return who === 'ann' ? ann.parts : bob.parts
    })
    const first = answer.run('ann')
    const second = answer.run('bob')
    answer.stop()
    answer.reset()
    await ann.give('a')
    await bob.give('b')
    await ann.end()
    await bob.end()
    expect(await first).toEqual({ end: 'done', value: ['a'] })
    expect(await second).toEqual({ end: 'done', value: ['b'] })
    expect(signals.map((signal) => signal.aborted)).toEqual([false, false])
  })

  it('with a client of one visitor, keeps what came and the failure', async () => {
    const answer = make(
      own(),
      async function* (_: string) {
        yield 'half'
        throw new Error('cut')
      },
      { initial: '', reduce: (so, part: string) => so + part },
    )
    await answer.run('of ann')
    expect(answer).toMatchObject({ current: 'half', pending: false, error: new Error('cut') })
  })
})

describe('a stream of a hook that a module makes on a server', () => {
  it('keeps nothing for the next visitor', async () => {
    const answer = createHookStream(createClient({ baseURL: 'http://test' }), async function* (_: string) {
      yield 'for ann'
      throw new Error('cut')
    })
    expect(await answer.run('of ann')).toEqual({ end: 'failed', value: ['for ann'], error: new Error('cut') })
    expect(answer.snapshot()).toEqual({ current: [], pending: false, error: undefined })
    expect(answer.snapshot()).toBe(answer.snapshot())
  })
})

describe('a stream of Vue that nothing has read', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('ends its request when the scope that made it goes', async () => {
    vi.stubGlobal('window', {})
    vi.stubGlobal('document', { visibilityState: 'visible', addEventListener() {}, removeEventListener() {} })
    const { api, open, text, call } = chat()
    const scope = effectScope()
    const answer = scope.run(() => vueStream(api, open, text))!
    const run = answer.run('unread')
    const sent = await call('unread')
    sent.send('some')
    // Not by a read: the part has come when the timers have run twice.
    await tick()
    await tick()
    scope.stop()
    expect(await run).toEqual({ end: 'stopped', value: 'some' })
    expect(sent.closed).toBe(true)
  })
})

describe('a stream whose reader has gone', () => {
  it('runs again for nobody, and bears a loop that cannot be left', async () => {
    let stop = () => {}
    let updates = 0
    const followedOnce: CreateSubscriber = (start) => {
      let begun = false
      return () => {
        if (begun) return
        begun = true
        stop = start(() => updates++)
      }
    }
    const parts: AsyncIterable<string> = {
      [Symbol.asyncIterator]: () => ({
        next: () => new Promise(() => {}),
        return: () => Promise.reject(new Error('cannot be left')),
      }),
    }
    const answer = createStream(followedOnce)(own(), () => parts)
    expect(answer.pending).toBe(false)
    const first = answer.run()
    expect(updates).toBe(1)
    stop()
    expect(await first).toEqual({ end: 'stopped', value: [] })
    // Nobody is told any more, and the run is as any other.
    const second = answer.run()
    expect(answer.pending).toBe(true)
    answer.stop()
    expect(await second).toEqual({ end: 'stopped', value: [] })
    await tick()
    expect(updates).toBe(1)
  })
})

describe('a stream at its edges', () => {
  it('closes the body of a call that answers after the stop, when `open` did nothing with the signal', async () => {
    let cancelled = false
    let answerNow = (_: Response) => {}
    const api = createClient({
      baseURL: 'http://test',
      cache: { shared: false },
      fetch: () => new Promise<Response>((resolve) => (answerNow = resolve)),
    })
    const answer = stream(api, async (question: string) => readEvents(await api.post('/chat', { question })))
    const run = answer.run('late')
    await tick()
    answer.stop()
    expect(await run).toEqual({ end: 'stopped', value: [] })
    const body = new ReadableStream<Uint8Array>({
      cancel: () => {
        cancelled = true
      },
    })
    answerNow(new Response(body, { headers: { 'content-type': 'text/event-stream' } }))
    await vi.waitFor(() => expect(cancelled).toBe(true), { interval: 1 })
  })

  it('says how a run ended when its loop throws as it is left', async () => {
    const parts: AsyncIterable<string> = {
      [Symbol.asyncIterator]: () => ({
        next: () => new Promise(() => {}),
        return: () => {
          throw new Error('cannot be left')
        },
      }),
    }
    const answer = stream(own(), () => parts)
    const run = answer.run()
    await tick()
    answer.stop()
    expect(await run).toEqual({ end: 'stopped', value: [] })
  })

  it('listens to its signal for one part at a time, however many come', async () => {
    const add = vi.spyOn(AbortSignal.prototype, 'addEventListener')
    const remove = vi.spyOn(AbortSignal.prototype, 'removeEventListener')
    const answer = stream(
      own(),
      async function* () {
        for (let n = 0; n < 500; n++) yield n
      },
      { initial: 0, reduce: (sum, n: number) => sum + n },
    )
    expect(await answer.run()).toEqual({ end: 'done', value: 124_750 })
    expect(add.mock.calls.length).toBeGreaterThan(500)
    expect(remove.mock.calls.length).toBe(add.mock.calls.length)
    add.mockRestore()
    remove.mockRestore()
  })
})

describe('a stream of Svelte that nothing has read', () => {
  it('ends its request with the component that made it', async () => {
    const { api, open, text, call } = chat()
    let answer!: ReturnType<typeof svelteStream<string, { data: string }, string>>
    const destroy: () => void = effect_root(() => {
      push({}, true)
      answer = svelteStream(api, open, text)
      pop()
    })
    flushSync()
    const run = answer.run('unread')
    const sent = await call('unread')
    sent.send('some')
    // Not by a read: the part has come when the timers have run twice.
    await tick()
    await tick()
    destroy()
    expect(await run).toEqual({ end: 'stopped', value: 'some' })
    expect(sent.closed).toBe(true)
  })
})
