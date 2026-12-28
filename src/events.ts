/** What a client tells its subscribers: an answer was stored, or answers with these tags were dropped. */
export type ClientEvent = { type: 'set'; key: string } | { type: 'invalidate'; tags: readonly string[] }

export type Listener = (event: ClientEvent) => void

export interface Events {
  /** Returns the function that ends the subscription. */
  subscribe(listener: Listener): () => void
  emit(event: ClientEvent): void
}

/** The events of one client and of those made from it. They stay in the process. */
export function createEvents(): Events {
  // An object for each subscription, so that one function can listen twice and leave once.
  const subscriptions = new Set<{ listener: Listener }>()
  return {
    subscribe(listener) {
      const subscription = { listener }
      subscriptions.add(subscription)
      return () => void subscriptions.delete(subscription)
    },
    emit(event) {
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
