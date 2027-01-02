/**
 * The `resource` and the `pages` of `bind(api)`, for the three entries of re-runes: those of re-runes
 * with getby under them.
 */
import type { Resource, ResourceIdle, ResourceOptions } from '@re-runes/core/runes/reactivity'
import type { Entry, Tag } from '../cache.js'
import {
  type Client,
  changesOf,
  clientWithin,
  lifetimeOf,
  listenTo,
  patchingOf,
  sharedBetweenVisitors,
  type TypedClient,
  taggedOf,
  taken,
} from '../client.js'
import { type ClientEvent, type Patch, touches } from '../events.js'
import type { Whereabouts } from '../fetch.js'
import { identityOf, sameData } from '../identity.js'
import { type BindOptions, cacheOf, type QueryCall, type ResourceCall } from '../reactive.js'

/** What a fetcher of a bound `resource` gets beside the value of the source. */
export interface FetcherContext<A extends Client | TypedClient<any> = Client> {
  /** Aborts when the source changes or the last reader goes. The calls of `api` have it already. */
  signal: AbortSignal
  /**
   * The client, for the calls inside: what they read is what the answer depends on, so a drop of any of
   * it has the fetcher run again. Those of another client, or of `fetch`, are not heard of.
   */
  api: A
}

/** The options of a bound `resource` with a fetcher: those of `resource` of re-runes, and `tags`. */
export type FetcherOptions<S, T> = ResourceOptions<T> & {
  /**
   * Names that the answer depends on beside what the calls of `api` read: a drop of one of them,
   * `{ tags: ['board'] }`, has the fetcher run again. The calls of `api` are kept with them too.
   */
  tags?: readonly Tag[] | ((value: Exclude<S, ResourceIdle>) => readonly Tag[])
}

/**
 * The `resource` of `bind(api)` with a fetcher, for a read that is made of several calls:
 * `resource(() => id, async (id, { api }) => ({ user: await api(`/users/${id}`), … }))`.
 */
export interface FetchedResource {
  <S, T, A extends Client | TypedClient<any> = Client>(
    source: () => S,
    fetcher: (value: Exclude<S, ResourceIdle>, context: FetcherContext<A>) => Promise<T>,
    options: FetcherOptions<S, T> & { initial: NoInfer<T> },
  ): Resource<T, T, Exclude<S, ResourceIdle>>
  <S, T, A extends Client | TypedClient<any> = Client>(
    source: () => S,
    fetcher: (value: Exclude<S, ResourceIdle>, context: FetcherContext<A>) => Promise<T>,
    options?: FetcherOptions<S, T>,
  ): Resource<T, T | undefined, Exclude<S, ResourceIdle>>
}

/** What `bindResource` and `bindPages` of re-runes take: how a call is sent, and what says that an answer is old. */
interface ResourceClient {
  send(call: ResourceCall, context: { signal: AbortSignal }): Promise<unknown>
  follow(old: () => void, shown: () => ResourceCall | undefined): () => void
  /** Whether an answer that was asked for at `at` was dropped. Asked in a render, by re-runes after 0.20.1. */
  isOld(call: ResourceCall, at: number): boolean
}

/** What is used of the resource that re-runes gives. */
interface Bindable {
  readonly error: unknown
  set(value: never, options?: { for: never }): void
  load(): Promise<unknown>
  refetch(): Promise<void>
  invalidate(): Promise<void>
  clear(): void
  readonly loading: boolean
  update(change: (value: never) => unknown, options?: { for: never }): void
  dehydrate(): { key: string; data: unknown } | undefined
}

/** The options of a resource that are read here; `next` and `all` are those of `pages`. */
interface Options {
  initial?: unknown
  hydrate?: { key: string }
  next?(last: unknown, first: ResourceCall, pages: readonly unknown[]): ResourceCall | undefined
  all?: boolean
  staleTime?: number
  refetchOnFocus?: boolean
  refetchOnReconnect?: boolean
  refetchInterval?: number
  tags?: readonly Tag[] | ((value: never) => readonly Tag[])
}

/** A fetcher as the code has it: its source gives any value that is plain data, and it is taken as a call. */
type Fetcher = (value: never, context: FetcherContext) => Promise<unknown>

/**
 * Where a call is kept, and the call. `dropped`: when a drop was noticed that came while nobody listened.
 * `at`: when its answer came.
 */
type Place = Whereabouts & { call: ResourceCall; dropped?: number; at?: number }

/**
 * Of a resource that forgets what was dropped: a call whose answer it may keep. `drops`: how many named it
 * since its answer came. No `tags`: where it is kept is not known, and any drop may be of it.
 */
interface Held {
  call: ResourceCall
  tags?: readonly string[]
  drops: number
}

/** Whether a source asks for nothing, as re-runes has it: `0` and `''` are values for a fetcher. */
const isOff = (value: unknown) => value === undefined || value === null || value === false

/** How many calls of one resource are known by where they are kept. Past it, any drop makes all old. */
const PLACES = 200

/** How many calls are known to have been written by hand, for one client. Past it the oldest is forgotten. */
const WRITTEN = 1000

/** For how many of them, the last ones, what was written is held too, to compare it. */
const HELD = 50

/** A write by hand, or an `invalidate()`: when, and what was written, where that is known. */
interface Mark {
  at: number
  value?: { is: unknown } | undefined
}

/** An answer that was stored. */
type Stored = Extract<ClientEvent, { type: 'set' }>

/**
 * For each client, its resources that nothing reads now: each still takes an answer that is stored for
 * a call that it keeps, so that its next reader does not begin with the one from before. They are held
 * weakly: a resource that the app has let go of is not kept for this.
 */
interface Unread {
  takers: Set<WeakRef<(event: ClientEvent) => void>>
  /** Ends the one subscription that they share. */
  off?: (() => void) | undefined
}
const unread = new WeakMap<Client, Unread>()

/** One listener for all of them. It must not hold the client, which would then never be let go of. */
const tell = (all: Unread) => (event: ClientEvent) => {
  for (const ref of [...all.takers]) {
    const take = ref.deref()
    if (!take) all.takers.delete(ref)
    else take(event)
  }
  if (all.takers.size) return
  all.off?.()
  all.off = undefined
}

/**
 * For each client, when a resource of it last had a call written by `set()` or `update()`, or said to
 * be old by `invalidate()`. What getby kept before that is not given to a resource again: it would
 * undo the write. All resources of a client share it, since the next to ask may be another one: a
 * member that `keyed` makes anew.
 */
const written = new WeakMap<Client, Map<string, Mark>>()

const ready = (call: ResourceCall): QueryCall => (typeof call === 'string' ? { url: call } : call)

/** A call as text, as re-runes tells calls apart: by what JSON has of it, in any order. */
const nameOf = (call: ResourceCall) => identityOf(JSON.parse(JSON.stringify(ready(call))))

/** A page that a load has collected, and what was written by hand for it since. */
interface Collected {
  name: string
  is: unknown
  written?: { is: unknown } | undefined
}

/** The calls of the pages of a list: the first, and for each page after it what `next` gave. */
function callsOf(list: readonly unknown[], first: ResourceCall, next: NonNullable<Options['next']>) {
  const calls = [first]
  for (const [at, page] of list.slice(0, -1).entries()) {
    const call = next(page, first, list.slice(0, at + 1))
    if (call === undefined) break
    calls.push(call)
  }
  return calls
}

/**
 * Makes the `resource` of `bind(api)` for an entry, of the `bindResource` of its re-runes package.
 * The resource keeps its answers by the call, as re-runes does, and getby is under it: it sends
 * each call, and tells the resource which drop made an answer old and which answer was stored anew.
 *
 * With `bindPages` it makes `pages`, whose answer is a list of what several calls gave. A drop of
 * one of them makes the list old, and an answer that was stored anew is put in the place of its page.
 */
export function createResource<Bound extends (source: () => any, options: any) => any>(
  bindResource: (client: ResourceClient) => Bound,
  /** Whether this is where nothing is followed: on a server. */
  server: boolean,
  /** Whether the answer is a list of pages. */
  paged = false,
): (api: Client, binding?: BindOptions['resource']) => Bound {
  /** Whether this re-runes asks `isOld`: each answer is then old by its own call. Before, a missed drop made all old. */
  let asks = false
  return (api, { forgetDropped = false, refetchOnReconnect = false, finish = false } = {}) => {
    const shared = written.get(api) ?? new Map<string, Mark>()
    written.set(api, shared)
    return ((source: () => ResourceCall | null | undefined | false, second?: unknown, third?: unknown) => {
      const fetcher = !paged && typeof second === 'function' ? (second as Fetcher) : undefined
      const options = (fetcher ? third : second) as Options | undefined
      /** With a fetcher they are of this resource: its source gives values and no calls. */
      const marks = fetcher ? new Map<string, Mark>() : shared
      const mark = (call: ResourceCall, value?: Mark['value']) => {
        const name = nameOf(call)
        const before = marks.get(name)
        marks.delete(name)
        // What was said to be old is so also where the same is written again.
        marks.set(name, { at: Date.now(), value: before && !before.value ? undefined : value })
        if (marks.size > WRITTEN) marks.delete(marks.keys().next().value!)
        const past = [...marks.values()].at(-HELD - 1)
        if (past) past.value = undefined
      }
      /**
       * Whether what getby keeps for a call is from before it was written, and says something else. In
       * doubt it does.
       */
      const outdated = async (call: ResourceCall) => {
        const name = nameOf(call)
        const made = marks.get(name)
        if (!made) return false
        const { url, ...rest } = ready(call)
        const kept = await api.peek(url, rest).catch(() => undefined)
        if (!kept?.storedAt) return true
        if (kept.storedAt <= made.at) return !made.value || !sameData(kept.data, made.value.is)
        if (marks.get(name) === made) marks.delete(name)
        return false
      }
      const next = paged ? options?.next : undefined
      /** Where each call that was sent is kept: its tags say which drop makes it old. */
      const places = new Map<string, Place>()
      /** Calls were forgotten, so a drop may be of one of them. */
      let lost = false
      /** An answer of the server, which was never sent from here: until its place is known, any drop may be of it. */
      let brought = options?.hydrate !== undefined
      /** Runs while that place is asked for. */
      let placing: Promise<void> | undefined
      /**
       * The requests of this resource that run now, by key: what is stored for one is its own answer,
       * unless it was written by hand. That one is newer than the answer that is on its way.
       */
      const asking = new Map<string, Set<{ newest?: Entry }>>()
      /**
       * The pages that the last load of a list has by now, and what was written by hand for one of them
       * since: re-runes ends the load with what it has collected.
       */
      let load: { signal: AbortSignal; pages: Collected[] } | undefined
      /** With a fetcher: what its last good answer was made of, by source value. A drop leaves it. */
      const madeOf = new Map<string, readonly string[]>()
      let seen = api.drops()
      /** Up to where the events of the client were heard, for when nothing listens. */
      let heard = changesOf(api).count
      /** When a drop was last noticed that nobody heard: what has no known place and is from before it is old. */
      let missed: number | undefined
      let followed = false
      /** The call that is shown, while something reads the resource. */
      let showing: () => ResourceCall | undefined = () => undefined
      let made: Bindable
      /** The writes of `made` as re-runes has them, for what getby itself stored. */
      let put: Pick<Bindable, 'set' | 'update'>
      /** False while a drop makes the answers old: getby knows which of them it still has. */
      let outside = true
      /** `refetch()` is called now: the request that it sends asks the server. */
      let refetching = false
      /** With `finish`: the requests that were left and go on, by call. */
      const leftOver = new Map<AbortController, string>()
      const endLeft = (name?: string) => {
        for (const [one, of] of leftOver) if (name === undefined || of === name) one.abort()
      }
      /** The signals of such requests: a list sends a call for each of its pages with the same one. */
      const anew = new WeakSet<AbortSignal>()

      /** With `forgetDropped`: the calls whose answers may be kept, by name. Unlike `places`, a drop leaves them. */
      const held = forgetDropped && !server ? new Map<string, Held>() : undefined
      /** Where those were that it has forgotten, for an answer that is written by hand after that. */
      const gone = new Map<string, readonly string[]>()
      /** There were too many of them, so a drop may be of one that is not known. */
      let spilled = false
      /** A drop came then: it may be of any of them. */
      let doubt = false
      /** The signals of the requests that run. One that a `load()` waits for goes on while nothing reads. */
      const inFlight = new Set<AbortSignal>()
      const isAsking = () => [...inFlight].some((signal) => !signal.aborted)
      const hold = (call: ResourceCall, tags?: readonly string[]): Held | undefined => {
        if (!held) return undefined
        const name = nameOf(call)
        const known = tags ?? gone.get(name)
        gone.delete(name)
        const one: Held = { call, drops: held.get(name)?.drops ?? 0, ...(known && { tags: known }) }
        held.delete(name)
        held.set(name, one)
        if (held.size > PLACES) {
          held.delete(held.keys().next().value!)
          spilled = true
        }
        return one
      }
      /** The call that was sent last, and when who reads the resource began to. */
      let last: string | undefined
      let began = 0
      /** The signals of the loads that `refetchInterval` began. */
      const polls = new WeakSet<AbortSignal>()
      /**
       * Whether `refetchInterval` asks: for what was sent last and has been answered since somebody
       * reads. It asks the server, whatever getby's cache has.
       */
      const isPolled = (name: string, signal: AbortSignal) => {
        // Of a list, the first page says it: the others alternate with it, and are sent with its signal.
        const first = paged ? showing() : undefined
        if (first !== undefined && JSON.stringify(first) !== name) return polls.has(signal)
        const again = last === name
        last = name
        if (!options?.refetchInterval || !followed || !again || !((places.get(name)?.at ?? 0) >= began)) {
          return false
        }
        polls.add(signal)
        return true
      }
      if (held && options?.hydrate) hold(JSON.parse(options.hydrate.key))

      /** Whether the `update` of the write that drops has written what is kept there. */
      const isPatched = (where: Whereabouts | undefined, patch: Patch | undefined) =>
        !!where &&
        !!patch &&
        (patch.places.has(where) || (where.key !== undefined && patch.keys.has(where.key)))

      /** Notes which answers a drop names. Not those that were asked for again after the same change. */
      const lose = ({ tags, except, patch }: Extract<ClientEvent, { type: 'invalidate' }>) => {
        doubt ||= spilled
        for (const one of held?.values() ?? []) {
          if (patch?.places.has(one) || isPatched(places.get(JSON.stringify(one.call)), patch)) continue
          if (!one.tags || (touches(one.tags, tags) && !(except && touches(one.tags, except)))) one.drops++
        }
      }

      /**
       * Forgets what was dropped and not answered since. re-runes drops all that it keeps or nothing, so
       * the others are given back, as old: when they came is not known to it any more.
       */
      const forget = () => {
        // To forget ends what runs: after it, then.
        if (!held || followed || isAsking()) return
        if (!doubt && ![...held.values()].some((one) => one.drops)) return
        const stays = (call: ResourceCall) => held.get(nameOf(call))?.drops === 0
        const kept: [call: ResourceCall, value: unknown][] = []
        for (const { call } of doubt ? [] : [...held.values()]) {
          put.update(
            (value) => {
              try {
                // A list goes with any of its pages.
                const calls = next && Array.isArray(value) ? callsOf(value, call, next) : [call]
                if (calls.every(stays)) kept.push([call, value])
              } catch (error) {
                // A `next` that throws: of what the list is made is not known.
                console.error(error)
              }
              return value
            },
            { for: call as never },
          )
        }
        made.clear()
        spilled = false
        doubt = false
        for (const [name, one] of held) {
          if (!one.drops) continue
          held.delete(name)
          if (gone.size >= PLACES) gone.clear()
          if (one.tags) gone.set(name, one.tags)
        }
        for (const [call, value] of kept) put.set(value as never, { for: call as never })
        void invalidate()
      }

      /** Whether a drop that came while nothing listened was of what is kept there. In doubt it was. */
      const wasDropped = (where: Whereabouts) => {
        const { tags } = where
        if (followed || api.drops() === seen) return false
        const { list } = changesOf(api, heard)
        return (
          !list ||
          list.some(
            (one) =>
              one.tags &&
              touches(tags, one.tags) &&
              !(one.except && touches(tags, one.except)) &&
              !isPatched(where, one.patch),
          )
        )
      }

      /** Finds where the answer of the server is kept, when it is the one that is shown. */
      const place = async (first: ResourceCall, data: unknown) => {
        try {
          const calls = next && Array.isArray(data) ? callsOf(data, first, next) : [first]
          const found = await Promise.all(
            calls.map((call) => {
              const { url, ...rest } = ready(call)
              return api.where(url, rest)
            }),
          )
          // Not where a drop came first: the call was sent again, and has its place from that.
          if (brought) {
            for (const [at, where] of found.entries()) {
              const call = calls[at]!
              places.set(JSON.stringify(call), { ...where, call })
              hold(call, where.tags)
            }
          }
          brought = false
        } catch {
          // It has no place: any drop makes it old.
        } finally {
          placing = undefined
        }
      }

      /**
       * Puts an answer in the place of its page, in each list that is kept and has it. As a whole new
       * answer it would be a list of that page alone, and to make the list old would have two lists of
       * the same calls ask each other for ever.
       */
      const turn = (of: ResourceCall, value: unknown, after: NonNullable<Options['next']>) => {
        const page = JSON.stringify(of)
        // Which of the calls begins a list is not known: `update` does nothing for one that does not.
        for (const { call: first } of [...places.values()]) {
          put.update(
            (list: unknown[]) => {
              const at = callsOf(list, first, after).findIndex((call) => JSON.stringify(call) === page)
              if (at < 0) return list
              return list.map((one, index) => (index === at ? value : one))
            },
            { for: first as never },
          )
        }
      }

      /** Takes an answer that another call, a query or `api.set` stored for a call whose answer is kept here. */
      const take = (event: ClientEvent): void => {
        if (event.type !== 'set') {
          // Nothing reads the resource: who reads it next finds by itself that a drop was missed.
          lose(event)
          forget()
          return
        }
        // `api.set` waits for it: a drop right after it would have the place forgotten.
        taken(event.entry, placing ? placing.then(() => keep(event)) : keep(event))
      }
      const keep = async (event: Stored): Promise<void> => {
        const reads: Promise<void>[] = []
        const running = asking.get(event.key)
        if (running) {
          // After a write by hand it is the answer of a request that began later: newer than both.
          if (!event.entry.byHand && ![...running].some((one) => one.newest)) return
          for (const one of running) one.newest = event.entry
        }
        for (const [name, { key, call }] of places) {
          if (key !== event.key) continue
          const holds = held?.get(nameOf(call))
          const before = holds?.drops
          const shows = (value: unknown) => {
            if (places.get(name)?.key !== key) return
            // It is newer than the drops before it.
            if (holds && holds.drops === before) holds.drops = 0
            if (next) {
              turn(call, value, next)
              const page = load?.pages.find((one) => one.name === name)
              if (page) page.written = { is: value }
              return
            }
            const now = followed ? showing() : undefined
            // The one that is shown is as fresh as an answer now. Another one is changed only where it
            // is still kept: to store it would push out one that was read since, or bring back one
            // that `clear()` has dropped.
            if (now !== undefined && JSON.stringify(now) === name) {
              put.set(value as never, { for: call as never })
            } else {
              put.update(() => value, { for: call as never })
            }
          }
          const done = api.read(event.entry, ready(call)).then(
            (value) => {
              try {
                shows(value)
              } catch (error) {
                // Such as a `next` that throws. It must not fail the `api.set` that waits for this.
                console.error(error)
              }
            },
            // It cannot be read: the resource keeps what it has.
            () => {},
          )
          reads.push(done)
        }
        await Promise.all(reads)
      }
      const taker = new WeakRef(take)
      /** From here on nothing reads the resource: it hears with the others. */
      const rest = () => {
        const others = unread.get(api) ?? { takers: new Set() }
        unread.set(api, others)
        others.takers.add(taker)
        others.off ??= listenTo(api, tell(others))
      }

      /** With `refetchOnReconnect`: asks for what is shown, unless it is fresh or on its way. */
      const reconnected = (shown: () => ResourceCall | undefined) => {
        const call = shown()
        if (call === undefined || made.loading) return
        const age = Date.now() - (places.get(JSON.stringify(call))?.at ?? 0)
        // Not as `refetch()` of the app: getby's cache may still have a fresh answer.
        if (made.error !== undefined || age >= (options?.staleTime ?? 0)) void refetch()
      }

      const placeOf = (where: Whereabouts, call: ResourceCall): Place => {
        if (places.size >= PLACES) {
          places.clear()
          lost = true
        }
        const name = JSON.stringify(call)
        // When it was last answered stays known: a poll that failed is followed by another one.
        const place: Place = { ...where, call, at: places.get(name)?.at }
        places.set(name, place)
        return place
      }

      /** Runs the fetcher of the app, and notes what its answer depends on. */
      const run = async (fetch: Fetcher, value: ResourceCall, signal: AbortSignal): Promise<unknown> => {
        const named = options?.tags
        const names = (typeof named === 'function' ? named(value as never) : named) ?? []
        const text = JSON.stringify(value)
        const polled = isPolled(text, signal)
        const heard = new Set(taggedOf(api, names))
        // Until it has ended, also what the answer that is shown depends on. The list grows with each call.
        const tags = [...new Set([...heard, ...(places.get(text)?.tags ?? madeOf.get(text) ?? [])])]
        const place = placeOf({ url: '', tags }, value)
        const holds = hold(value, tags)
        const before = holds?.drops
        const mark = nameOf(value)
        const made = marks.get(mark)
        const sending = new AbortController()
        const abort = () => {
          if (!finish || refetching || !outside) return sending.abort(signal.reason)
          leftOver.set(sending, text)
        }
        if (signal.aborted) abort()
        signal.addEventListener('abort', abort)
        try {
          const within = clientWithin(api, {
            signal: sending.signal,
            tags: names,
            reload: anew.has(signal) || polled || made !== undefined,
            hear(more) {
              for (const tag of more) {
                heard.add(tag)
                if (!tags.includes(tag)) tags.push(tag)
              }
            },
          })
          const answer = await fetch(value as never, { signal: sending.signal, api: within })
          if (signal.aborted) throw signal.reason
          tags.splice(0, tags.length, ...heard)
          if (madeOf.size >= PLACES) madeOf.clear()
          madeOf.set(text, tags)
          if (marks.get(mark) === made) marks.delete(mark)
          place.at = Date.now()
          if (holds && holds.drops === before) holds.drops = 0
          return answer
        } finally {
          signal.removeEventListener('abort', abort)
          leftOver.delete(sending)
        }
      }

      /** Sends a call, and notes where its answer is kept. */
      const ask = async (call: ResourceCall, signal: AbortSignal): Promise<unknown> => {
        const { url, ...rest } = ready(call)
        const polled = isPolled(JSON.stringify(call), signal)
        const where = await api.where(url, rest)
        const place = placeOf(where, call)
        const holds = hold(call, where.tags)
        const before = holds?.drops
        const { key } = where
        const own: { newest?: Entry } = {}
        if (key !== undefined) asking.set(key, (asking.get(key) ?? new Set()).add(own))
        // An answer written by hand ends the request for re-runes, and not for getby: others may wait
        // for the same one, and would ask again, with an answer that undoes the write.
        const sending = new AbortController()
        const abort = () => {
          // Who asks anew, and a drop, do not wait for the one before.
          const ends = finish && key !== undefined && lifetimeOf(api, rest) > 0 && !refetching && outside
          if (ends) leftOver.set(sending, JSON.stringify(call))
          else if (!own.newest) sending.abort(signal.reason)
        }
        if (signal.aborted) abort()
        signal.addEventListener('abort', abort)
        try {
          const made = marks.get(nameOf(call))
          // A call that is not cached is sent as it is: the mode alone would have a `POST` cached.
          const reload = key !== undefined && (anew.has(signal) || polled || (await outdated(call)))
          const sent = reload ? { url, ...rest, cache: cacheOf(rest.cache, {}, true) } : ready(call)
          // A read drops nothing, also one that is a POST.
          const answer = await api.send(sent, { signal: sending.signal, invalidates: false })
          // With `finish`: getby has the answer, and nothing waits for it here.
          if (signal.aborted && !own.newest) throw signal.reason
          if (reload && marks.get(nameOf(call)) === made) marks.delete(nameOf(call))
          place.at = Date.now()
          // Not one that re-runes has given up, nor one that a drop came after.
          if (holds && !signal.aborted && holds.drops === before) holds.drops = 0
          const is = own.newest ? await api.read(own.newest, ready(call)).catch(() => answer) : answer
          if (next) {
            if (load?.signal !== signal) load = { signal, pages: [] }
            load.pages.push({ name: JSON.stringify(call), is })
          }
          return is
        } finally {
          signal.removeEventListener('abort', abort)
          leftOver.delete(sending)
          if (key !== undefined) {
            const running = asking.get(key)!
            running.delete(own)
            if (!running.size) asking.delete(key)
          }
        }
      }

      const client: ResourceClient = {
        async send(call, { signal }) {
          if (refetching) anew.add(signal)
          if (anew.has(signal) || !outside) endLeft(JSON.stringify(call))
          const sent = () => (fetcher ? run(fetcher, call, signal) : ask(call, signal))
          inFlight.add(signal)
          try {
            return await sent()
          } finally {
            inFlight.delete(signal)
            // Once who waits for it has the answer.
            if (held && !followed) setTimeout(forget)
          }
        },
        isOld(call, at) {
          asks = true
          const own = places.get(JSON.stringify(call))
          // Not sent from here, or forgotten: any drop may be of it.
          if (!own) return (!followed && api.drops() !== seen) || (missed !== undefined && at <= missed)
          // Which calls a list is made of is not known: one that was dropped makes it old, as when it is heard.
          const mine = next ? [...places.values()] : [own]
          return mine.some((one) => (one.dropped !== undefined && at <= one.dropped) || wasDropped(one))
        },
        follow(old, shown) {
          /** Every answer that the resource keeps is old: the one that is shown is asked for again. */
          const all = () => {
            places.clear()
            lost = false
            brought = false
            outside = false
            try {
              old()
            } finally {
              outside = true
            }
          }
          // A drop that nobody heard. A re-runes that asks learns from `isOld` which answers it made old,
          // the one that is shown before this. Another one is told that all are.
          if (api.drops() !== seen) {
            const gone = [...places.values()].filter(wasDropped)
            if (!asks || (next && gone.length)) all()
            else {
              missed = Date.now()
              for (const one of gone) one.dropped = missed
              brought = false
            }
          }
          seen = api.drops()
          followed = true
          began = Date.now()
          showing = shown
          unread.get(api)?.takers.delete(taker)
          const first = shown()
          // Of what a fetcher on the server read nothing is known: any drop is of it.
          const kept = brought && !fetcher && first !== undefined ? made.dehydrate() : undefined
          if (kept && kept.key === options?.hydrate?.key) placing ??= place(first!, kept.data)
          const hear = (event: ClientEvent) => {
            if (event.type === 'set') return take(event)
            lose(event)
            seen = api.drops()
            // What a write of this client and its event both speak of was asked for at the first
            // of the two, unless that failed.
            const asked = made.error === undefined ? event.except : undefined
            const gone = new Set<Place>()
            const dropped = (where: Whereabouts) =>
              touches(where.tags, event.tags) &&
              !(asked && touches(where.tags, asked)) &&
              !isPatched(where, event.patch)
            for (const where of event.gone ? places.values() : []) {
              if (!dropped(where) || !touches(where.tags, event.gone!)) continue
              // The answer of a fetcher may have more in it than what was deleted, such as its list.
              if (fetcher && event.tags.some((tag) => !event.gone!.includes(tag) && where.tags.includes(tag)))
                continue
              // It was deleted: who shows it is about to go, and who reads it next asks.
              where.dropped = Date.now()
              gone.add(where)
            }
            const hit = [...places.values()].filter((where) => !gone.has(where) && dropped(where))
            const now = shown()
            const own = now === undefined ? undefined : places.get(JSON.stringify(now))
            // A re-runes that asks hears of the others when they are read: only the one that is shown is asked for.
            if (
              lost ||
              brought ||
              (hit.length && (!asks || next || (own !== undefined && hit.includes(own))))
            )
              all()
            else for (const where of hit) where.dropped = Date.now()
          }
          const off = api.subscribe(hear)
          const online = () => reconnected(shown)
          // `refetchOnFocus` of re-runes listens for it too, and its own `refetchOnReconnect` goes first.
          const listens =
            refetchOnReconnect && !options?.refetchOnFocus && options?.refetchOnReconnect === undefined
          if (listens) globalThis.addEventListener?.('online', online)
          return () => {
            if (listens) globalThis.removeEventListener?.('online', online)
            followed = false
            off()
            seen = api.drops()
            heard = changesOf(api).count
            rest()
            // What was dropped while it was read, and left before the new answer. After a `load()` that
            // ends here has given its own.
            if (held) queueMicrotask(forget)
          }
        },
      }

      // re-runes asks for the next page with the list that it collects, before that is kept: what was
      // written since goes into it there.
      const collected: Options['next'] = (last, first, list) => {
        const pages = load?.pages ?? []
        if (
          pages.some((one) => one.written) &&
          pages.length === list.length &&
          pages.every((one, at) => one.is === list[at])
        ) {
          for (const [at, page] of pages.entries()) {
            if (!page.written) continue
            ;(list as unknown[])[at] = page.is = page.written.is
            page.written = undefined
          }
        }
        return next!(list.at(-1) ?? last, first, list)
      }
      made = bindResource(client)(source, next ? { ...options, next: collected } : options)
      put = { set: made.set.bind(made), update: made.update.bind(made) }
      const refetch = made.refetch.bind(made)
      const invalidate = made.invalidate.bind(made)
      // The client may serve many visitors, and a resource of a module would keep one visitor's
      // answer for the next. So nothing that it keeps is shown there, whatever is called on it:
      // `current` is `initial`, there is no `error` and nothing to hand to the page, and `load()`
      // gives the answer to the one who asked. A failure gives nothing.
      if (server && sharedBetweenVisitors(api)) {
        const load = async () => {
          const first = source()
          if (first === undefined || isOff(first)) return undefined
          const { signal } = new AbortController()
          try {
            if (!next) return await client.send(first, { signal })
            const list: unknown[] = []
            for (let call: ResourceCall | undefined = first; call !== undefined; ) {
              const page = await client.send(call, { signal })
              list.push(page)
              const after: ResourceCall | undefined = options?.all ? next(page, first, list) : undefined
              // The same call again would never end.
              if (JSON.stringify(after) === JSON.stringify(call)) return undefined
              call = after
            }
            return list
          } catch {
            return undefined
          } finally {
            places.clear()
          }
        }
        const shown: Record<PropertyKey, unknown> = {
          current: options?.initial,
          error: undefined,
          load,
          dehydrate: () => undefined,
        }
        if (next) {
          // Said of what is shown, so that the HTML is the same for everybody.
          const list = options?.initial as unknown[] | undefined
          Object.defineProperty(shown, 'hasMore', {
            get() {
              const first = list?.length ? source() : undefined
              return first ? next(list!.at(-1), first, list!) !== undefined : false
            },
          })
          shown.loadingMore = false
          shown.more = async () => {}
        }
        return new Proxy(made, {
          get(target, name) {
            if (Object.hasOwn(shown, name)) return shown[name]
            const value = Reflect.get(target, name, target)
            return typeof value === 'function' ? value.bind(target) : value
          },
        })
      }
      // Also before its first reader: it may have an answer of the server, or one written by hand.
      if (held) rest()
      /** Notes what a write by hand changed, for the call that it names or the one that is shown. */
      const note = (call: ResourceCall | undefined, before: unknown, after: unknown, late = false) => {
        const shown = call === undefined ? made.dehydrate()?.key : undefined
        const first = shown === undefined ? call : (JSON.parse(shown) as ResourceCall)
        if (first === undefined || isOff(first)) return
        // An `update()` does not end a request from before the write: its answer comes after it, without
        // what was written. So the drop of the write asks again.
        const patch = late ? undefined : patchingOf(api)
        const wrote = (call: ResourceCall, value: Mark['value']) => {
          mark(call, value)
          const one = held?.get(nameOf(call)) ?? hold(call)
          if (one) patch?.places.add(one)
          // `update()` changes a part, and what it changes stays as old as it was.
          if (one && before === undefined) one.drops = 0
        }
        const calls = next && Array.isArray(after) ? callsOf(after, first, next) : [first]
        // A list is patched as a whole: a drop of any of its pages would ask for all of it.
        for (const call of calls) {
          const place = places.get(JSON.stringify(call))
          if (place) patch?.places.add(place)
        }
        if (!next || !Array.isArray(after)) return wrote(first, { is: after })
        for (const [at, page] of calls.entries()) {
          if (!Array.isArray(before) || before[at] !== after[at]) wrote(page, { is: after[at] })
        }
      }
      const { clear } = made
      const own: Pick<Bindable, 'set' | 'update' | 'refetch' | 'invalidate' | 'clear'> = {
        clear() {
          const was = outside
          // What runs ends, also with `finish`.
          outside = false
          try {
            endLeft()
            return clear.call(made)
          } finally {
            outside = was
          }
        },
        set(value, given) {
          put.set(value, given)
          note(given?.for, undefined, value)
        },
        update(change, given) {
          let changed: [before: unknown, after: unknown] | undefined
          put.update((value) => {
            const after = change(value)
            changed = [value, after]
            return after
          }, given)
          if (changed) note(given?.for, ...changed, isAsking())
        },
        refetch() {
          refetching = true
          try {
            return refetch()
          } finally {
            refetching = false
          }
        },
        invalidate() {
          if (outside) for (const { call } of places.values()) mark(call)
          return invalidate()
        },
      }
      // On the resource itself: `begin()`, a group and the view that a component has all call these.
      for (const [name, value] of Object.entries(own)) {
        Object.defineProperty(made, name, { value, configurable: true, writable: true })
      }
      return made
    }) as Bound
  }
}
