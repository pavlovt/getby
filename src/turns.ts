/** What a call that is not sent yet waits for: the network, and the calls before it in its line. */
export interface Turns {
  /** Nothing when the page is online. Otherwise it resolves when it is, and rejects when `signal` aborts. */
  online(signal: AbortSignal | undefined): Promise<void> | undefined
  /**
   * Runs `call` when the calls with the same `line` before it have ended, however they did. `until`:
   * the line waits for it too, for what is done with what `call` gave.
   */
  inTurn<T>(
    line: string,
    signal: AbortSignal | undefined,
    call: () => Promise<T>,
    until?: Promise<void>,
  ): Promise<T>
  /** Rejects all that waits. Nothing of it was sent. */
  cancel(): void
}

/** What a call that is never sent rejects with. It is no failure: no hook makes another error of it. */
export class Unsent extends DOMException {
  constructor(why: string) {
    super(`getby: ${why}, so a call that waited was not sent.`, 'AbortError')
  }
}

/** What says whether there is a network. Node and workers of some kinds do not say: there, there is. */
const offline = () => (globalThis as { navigator?: { onLine?: boolean } }).navigator?.onLine === false

export function createTurns(): Turns {
  const lines = new Map<string, Promise<unknown>>()
  const waiting = new Set<(reason: unknown) => void>()

  /** Waits for what `start` resolves, until `signal` or `cancel()` ends it. */
  const held = (signal: AbortSignal | undefined, start: (done: () => void) => (() => void) | undefined) =>
    new Promise<void>((resolve, reject) => {
      if (signal?.aborted) return reject(signal.reason)
      const end = (settle: () => void) => () => {
        waiting.delete(cancel)
        signal?.removeEventListener('abort', abort)
        stop?.()
        settle()
      }
      const abort = end(() => reject(signal!.reason))
      const cancel = (reason: unknown) => end(() => reject(reason))()
      signal?.addEventListener('abort', abort, { once: true })
      waiting.add(cancel)
      const stop = start(end(resolve))
    })

  return {
    online(signal) {
      if (!offline()) return undefined
      return held(signal, (done) => {
        const look = () => {
          if (!offline()) done()
        }
        // A page that comes back from the browser's memory may have missed the event.
        for (const name of ['online', 'pageshow']) globalThis.addEventListener?.(name, look)
        return () => {
          for (const name of ['online', 'pageshow']) globalThis.removeEventListener?.(name, look)
        }
      })
    },

    inTurn(line, signal, call, until) {
      const ahead = lines.get(line)
      const mine = ahead
        ? held(signal, (done) => {
            void ahead.then(done)
            return undefined
          }).then(call)
        : call()
      // Who is behind one that gave up still waits for those before it.
      const end = Promise.allSettled([ahead, mine, until]).then(() => {
        if (lines.get(line) === end) lines.delete(line)
      })
      lines.set(line, end)
      return mine
    },

    cancel() {
      const reason = new Unsent('`cancelWaiting()` was called')
      for (const end of [...waiting]) end(reason)
    },
  }
}
