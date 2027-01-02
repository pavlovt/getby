import type { Entry } from './cache.js'

/**
 * What the `update` of a write has written by hand: the drop of that write leaves it, and nobody asks for it.
 */
export interface Patch {
  /** The keys of what `api.set` has written. */
  keys: Set<string>
  /** What a layer above keeps itself, such as a place of a resource that is bound. */
  places: Set<{ tags?: readonly string[] }>
  /** Puts back what the store had of them, after a drop. */
  back: Map<string, { tags: readonly string[]; store(): Promise<unknown> }>
}

/**
 * What a client tells its subscribers. `set`: an answer for this key was stored, by a request or
 * by hand; the entry is there so that a listener needs no read of the store. `invalidate`: the
 * answers with one of these tags were dropped. A listener that shows a URL compares the key and
 * the tags with those that `keyOf` of the client gives for it.
 */
export type ClientEvent =
  | {
      /** An answer was stored. */
      type: 'set'
      /** Its key in the store. */
      key: string
      /** The names that a drop of it uses. */
      tags: readonly string[]
      /** The URL it answers. */
      url: string
      /** What the store keeps of it. */
      entry: Entry
    }
  | {
      /** Answers were dropped. */
      type: 'invalidate'
      /** The names that were dropped. */
      tags: readonly string[]
      /**
       * Of a drop that a write of this client or its event left for the other: the names that the
       * other one dropped, after the same change. What has one of them was asked for again then,
       * and need not be now, unless that failed. The store has dropped all of `tags`.
       */
      except?: readonly string[]
      /** Of these `tags`, the names of what a `DELETE` has deleted. It is dropped, and who shows it need not ask for it. */
      gone?: readonly string[]
      /** What the `update` of the write has written: it is dropped for nobody. */
      patch?: Patch
    }

/**
 * An event as the log keeps it, for who was not listening: the tags of a drop, or the key and the
 * URL of an answer that was stored. The entry is held weakly: it is there to be compared.
 */
export type Change =
  | {
      tags: readonly string[]
      except?: readonly string[] | undefined
      patch?: Patch | undefined
      key?: undefined
    }
  | { key: string; url: string; entry: WeakRef<Entry>; tags?: undefined }

/** The events since `from`. No `list`: it was too long ago, and what happened is not known. */
export interface Changes {
  /** How many events there were. Given back as `from`, it asks for those that came after. */
  count: number
  list: readonly Change[] | undefined
}

/** Whether one of the names of an answer is among those that were dropped. */
export const touches = (tags: readonly string[], dropped: readonly string[]) =>
  dropped.some((tag) => tags.includes(tag))

/** How many events the log holds. */
const LOG = 256

/** What `api.subscribe` runs with each event. */
export type Listener = (event: ClientEvent) => void

export interface Events {
  /** Returns the function that ends the subscription. */
  subscribe(listener: Listener): () => void
  emit(event: ClientEvent): void
  /** How many `invalidate` events there were: who was not listening sees that it missed one. */
  readonly drops: number
  /** A drop begins: the store is still asked, and the event comes after. */
  begin(): void
  /** How many drops have begun, and when the last one did. A count that differs: a drop began since. */
  readonly begun: { count: number; at: number | undefined }
  /** What happened since `from`, for who follows the events without listening. */
  changes(from?: number): Changes
}

/** The events of one client and of those made from it. They stay in the process. */
export function createEvents(): Events {
  // An object for each subscription, so that one function can listen twice and leave once.
  const subscriptions = new Set<{ listener: Listener }>()
  let drops = 0
  let count = 0
  let begun = 0
  let begunAt: number | undefined
  const log: Change[] = []
  return {
    begin() {
      begun++
      begunAt = Date.now()
    },
    get begun() {
      return { count: begun, at: begunAt }
    },
    get drops() {
      return drops
    },
    subscribe(listener) {
      const subscription = { listener }
      subscriptions.add(subscription)
      return () => void subscriptions.delete(subscription)
    },
    changes(from = count) {
      const missed = count - from
      return { count, list: missed > log.length ? undefined : log.slice(log.length - missed) }
    },
    emit(event) {
      if (event.type === 'invalidate') drops++
      count++
      log.push(
        event.type === 'invalidate'
          ? { tags: event.tags, except: event.except, patch: event.patch }
          : { key: event.key, url: event.url, entry: new WeakRef(event.entry) },
      )
      if (log.length > LOG) log.shift()
      for (const { listener } of [...subscriptions]) {
        try {
          listener(event)
        } catch (error) {
          // One listener that fails must not keep the event from the others, or fail the request.
          console.error(error)
        }
      }
    },
  }
}

/** What the layers above still do with an entry that was written by hand. */
const taking = new WeakMap<Entry, Promise<unknown>>()

/** `api.set` of this entry ends after `done`, so that who waits for it then finds it shown. It must not fail. */
export function taken(entry: Entry, done: Promise<unknown>): void {
  if (entry.byHand) taking.set(entry, Promise.all([taking.get(entry), done]))
}

/** Ends when what `taken` was told of an entry has. */
export const takenIn = (entry: Entry): Promise<unknown> | undefined => taking.get(entry)
