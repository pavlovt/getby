/**
 * The `resource` and the `pages` of `bind(api)`, for the three entries of re-runes: those of re-runes
 * with torioki under them.
 */
import { type Client, sharedBetweenVisitors } from '../client.js'
import { type ClientEvent, touches } from '../events.js'
import type { Whereabouts } from '../fetch.js'
import type { QueryCall, ResourceCall } from '../reactive.js'

/** What `bindResource` and `bindPages` of re-runes take: how a call is sent, and what says that an answer is old. */
interface ResourceClient {
  send(call: ResourceCall, context: { signal: AbortSignal }): Promise<unknown>
  follow(old: () => void, shown: () => ResourceCall | undefined): () => void
}

/** What is used of the resource that re-runes gives. */
interface Bindable {
  readonly error: unknown
  set(value: never, options?: { for: never }): void
  load(): Promise<unknown>
  update(change: (value: never) => unknown, options?: { for: never }): void
  dehydrate(): { key: string; data: unknown } | undefined
}

/** The options of a resource that are read here; `next` and `all` are those of `pages`. */
interface Options {
  initial?: unknown
  hydrate?: { key: string }
  next?(last: unknown, first: ResourceCall, pages: readonly unknown[]): ResourceCall | undefined
  all?: boolean
}

/** Where a call is kept, and the call. */
type Place = Whereabouts & { call: ResourceCall }

/** How many calls of one resource are known by where they are kept. Past it, any drop makes all old. */
const PLACES = 200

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
 * The resource keeps its answers by the call, as re-runes does, and torioki is under it: it sends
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
): (api: Client) => Bound {
  const ready = (call: ResourceCall): QueryCall => (typeof call === 'string' ? { url: call } : call)
  return (api) =>
    ((source: () => ResourceCall | null | undefined | false, given?: unknown) => {
      const options = given as Options | undefined
      const next = paged ? options?.next : undefined
      /** Where each call that was sent is kept: its tags say which drop makes it old. */
      const places = new Map<string, Place>()
      /** Calls were forgotten, so a drop may be of one of them. */
      let lost = false
      /** An answer of the server, which was never sent from here: until its place is known, any drop may be of it. */
      let brought = options?.hydrate !== undefined
      /** Runs while that place is asked for. */
      let placing: Promise<void> | undefined
      /** The keys that this resource is asking for now: what is stored for one is its own answer. */
      const asking = new Map<string, number>()
      let seen = api.drops()
      let followed = false
      let made: Bindable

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
            }
          }
          brought = false
        } catch {
          // It has no place: any drop makes it old.
        } finally {
          placing = undefined
        }
      }

      const client: ResourceClient = {
        async send(call, { signal }) {
          const { url, ...rest } = ready(call)
          const where = await api.where(url, rest)
          if (places.size >= PLACES) {
            places.clear()
            lost = true
          }
          places.set(JSON.stringify(call), { ...where, call })
          const { key } = where
          if (key !== undefined) asking.set(key, (asking.get(key) ?? 0) + 1)
          try {
            // A read drops nothing, also one that is a POST.
            return await api.send(ready(call), { signal, invalidates: false })
          } finally {
            if (key !== undefined) {
              const left = asking.get(key)! - 1
              if (left) asking.set(key, left)
              else asking.delete(key)
            }
          }
        },
        follow(old, shown) {
          followed = true
          /** Every answer that the resource keeps is old: the one that is shown is asked for again. */
          const all = () => {
            places.clear()
            lost = false
            brought = false
            old()
          }
          // A drop that nobody heard: which answers it made old is not known.
          if (api.drops() !== seen) all()
          seen = api.drops()
          const first = shown()
          const kept = brought && first !== undefined ? made.dehydrate() : undefined
          if (kept && kept.key === options?.hydrate?.key) placing ??= place(first!, kept.data)
          const hear = (event: ClientEvent) => {
            if (event.type === 'invalidate') {
              seen = api.drops()
              // What a write of this client and its event both speak of was asked for at the first
              // of the two, unless that failed.
              const asked = made.error === undefined ? event.except : undefined
              const dropped = (where: Whereabouts) =>
                touches(where.tags, event.tags) && !(asked && touches(where.tags, asked))
              if (lost || brought || [...places.values()].some(dropped)) all()
              return
            }
            if (placing) {
              void placing.then(() => {
                if (followed) hear(event)
              })
              return
            }
            // An answer that another call, a query or `api.set` stored for the call that is shown.
            const first = shown()
            if (first === undefined || asking.has(event.key)) return
            const name = JSON.stringify(first)
            const stored = next ? [...places.values()].find(({ key }) => key === event.key) : places.get(name)
            if (stored?.key !== event.key) return
            api.read(event.entry, ready(stored.call)).then(
              (value) => {
                const now = shown()
                if (!followed || now === undefined || JSON.stringify(now) !== name) return
                if (!next) return made.set(value as never, { for: first as never })
                // In the place of its page. As a whole new answer it would be a list of that page alone,
                // and to make the list old would have two lists of the same calls ask each other for ever.
                const page = JSON.stringify(stored.call)
                made.update(
                  (list: unknown[]) => {
                    const at = callsOf(list, first, next).findIndex((call) => JSON.stringify(call) === page)
                    return list.map((one, index) => (index === at ? value : one))
                  },
                  { for: first as never },
                )
              },
              // It cannot be read: the resource keeps what it shows.
              () => {},
            )
          }
          const off = api.subscribe(hear)
          return () => {
            followed = false
            off()
            seen = api.drops()
          }
        },
      }

      made = bindResource(client)(source, options)
      // The client may serve many visitors, and a resource of a module would keep one visitor's
      // answer for the next. So nothing that it keeps is shown there, whatever is called on it:
      // `current` is `initial`, there is no `error` and nothing to hand to the page, and `load()`
      // gives the answer to the one who asked. A failure gives nothing.
      if (server && sharedBetweenVisitors(api)) {
        const load = async () => {
          const first = source()
          if (!first) return undefined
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
      return made
    }) as Bound
}
