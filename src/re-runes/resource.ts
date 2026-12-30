/**
 * The `resource` of `bind(api)`, for the three entries of re-runes: the `resource` of re-runes with
 * torioki under it.
 */
import { type Client, sharedBetweenVisitors } from '../client.js'
import { type ClientEvent, touches } from '../events.js'
import type { Whereabouts } from '../fetch.js'
import type { QueryCall, ResourceCall } from '../reactive.js'

/** What `bindResource` of re-runes takes: how a call is sent, and what says that an answer is old. */
interface ResourceClient {
  send(call: ResourceCall, context: { signal: AbortSignal }): Promise<unknown>
  follow(old: () => void, shown: () => ResourceCall | undefined): () => void
}

/** What is used of the resource that re-runes gives. */
interface Bindable {
  readonly error: unknown
  set(value: never, options?: { for: never }): void
  load(): Promise<unknown>
  dehydrate(): { key: string } | undefined
}

/** How many calls of one resource are known by where they are kept. Past it, any drop makes all old. */
const PLACES = 200

/**
 * Makes the `resource` of `bind(api)` for an entry, of the `bindResource` of its re-runes package.
 * The resource keeps its answers by the call, as re-runes does, and torioki is under it: it sends
 * each call, and tells the resource which drop made an answer old and which answer was stored anew.
 */
export function createResource<Bound extends (source: () => any, options?: any) => any>(
  bindResource: (client: ResourceClient) => Bound,
  /** Whether this is where nothing is followed: on a server. */
  server: boolean,
): (api: Client) => Bound {
  const ready = (call: ResourceCall): QueryCall => (typeof call === 'string' ? { url: call } : call)
  return (api) =>
    ((source: () => ResourceCall | null | undefined | false, given?: unknown) => {
      const options = given as { initial?: unknown; hydrate?: { key: string } } | undefined
      /** Where each call that was sent is kept: its tags say which drop makes it old. */
      const places = new Map<string, Whereabouts>()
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
      const place = async (call: ResourceCall) => {
        try {
          const { url, ...rest } = ready(call)
          const where = await api.where(url, rest)
          // Not where a drop came first: the call was sent again, and has its place from that.
          if (brought) places.set(JSON.stringify(call), where)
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
          places.set(JSON.stringify(call), where)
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
          if (brought && first !== undefined && made.dehydrate()?.key === options?.hydrate?.key) {
            placing ??= place(first)
          }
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
            const call = shown()
            if (call === undefined || asking.has(event.key)) return
            const name = JSON.stringify(call)
            if (places.get(name)?.key !== event.key) return
            api.read(event.entry, ready(call)).then(
              (value) => {
                const now = shown()
                if (followed && now !== undefined && JSON.stringify(now) === name) {
                  made.set(value as never, { for: call as never })
                }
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
          const call = source()
          if (!call) return undefined
          try {
            return await client.send(call, { signal: new AbortController().signal })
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
