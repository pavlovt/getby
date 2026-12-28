import type { Entry } from './cache.js'

/**
 * What a client tells its subscribers. `set`: an answer for this key was stored, by a request or
 * by hand; the entry is there so that a listener needs no read of the store. `invalidate`: the
 * answers with one of these tags were dropped. A listener that shows a URL compares the key and
 * the tags with those that `keyOf` of the client gives for it.
 */
export type ClientEvent =
  | { type: 'set'; key: string; tags: readonly string[]; url: string; entry: Entry }
  | { type: 'invalidate'; tags: readonly string[] }

export type Listener = (event: ClientEvent) => void

export interface Events {
  /** Returns the function that ends the subscription. */
  subscribe(listener: Listener): () => void
  emit(event: ClientEvent): void
  /** How many `invalidate` events there were: who was not listening sees that it missed one. */
  readonly drops: number
}

/** The events of one client and of those made from it. They stay in the process. */
export function createEvents(): Events {
  // An object for each subscription, so that one function can listen twice and leave once.
  const subscriptions = new Set<{ listener: Listener }>()
  let drops = 0
  return {
    get drops() {
      return drops
    },
    subscribe(listener) {
      const subscription = { listener }
      subscriptions.add(subscription)
      return () => void subscriptions.delete(subscription)
    },
    emit(event) {
      if (event.type === 'invalidate') drops++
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
