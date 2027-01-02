import { type ComponentType, createElement, type ReactNode, useState } from 'react'
import { act, create } from 'react-test-renderer'
import type { Client } from '../../src/index.js'
import { useAction, useQuery, useStream } from '../../src/react.js'
import type {
  Action,
  OpenStream,
  Query,
  QueryOptions,
  QuerySource,
  RunOptions,
  Stream,
  StreamOptions,
} from '../../src/reactive.js'
import type { AnyStream, Entry, Options, Seen, SeenStream } from '../contract.js'

/** What React complained of: a snapshot that is not kept, an update in a render. A test expects none. */
export const complaints: string[] = []
const complain = console.error
console.error = (...told: unknown[]) => {
  // The test renderer says once that it is deprecated. It is what renders without a DOM.
  if (String(told[0]).includes('react-test-renderer is deprecated')) return
  complaints.push(String(told[0]))
  complain(...told)
}

/** Renders `element` at once, effects and all. `flush` does what waits, as a browser would a moment later. */
export function render(element: ReactNode) {
  // The renderer of React 18 makes a root of before React 18 when it is not told to, and no app has that.
  const concurrent = { unstable_isConcurrent: true } as never
  // The types of the renderer leave `unstable_flushSync` out.
  const root = create(null as never, concurrent) as ReturnType<typeof create> & {
    unstable_flushSync(change: () => void): void
  }
  let shown = element
  const flush = (change?: () => void) => {
    if (change) return root.unstable_flushSync(change)
    // `flushSync` leaves an update that came outside an event, as any `setState` in a timer or after an
    // `await`: React does it in a task of its own. `act` does that now, for a root that has something to
    // do: the same element again, which renders nothing.
    const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    const before = env.IS_REACT_ACT_ENVIRONMENT
    env.IS_REACT_ACT_ENVIRONMENT = true
    try {
      act(() => root.update(shown as never))
    } finally {
      env.IS_REACT_ACT_ENVIRONMENT = before
    }
  }
  flush(() => root.update(element as never))
  return {
    flush,
    update(next: ReactNode) {
      shown = next
      flush(() => root.update(next as never))
    },
    unmount: () => flush(() => root.unmount()),
  }
}

/**
 * `getby.js/react` for the contract: a component for each query, which runs its source at each
 * render. `Around` is put around each of them: `StrictMode`, or nothing.
 */
export function react(Around?: ComponentType<{ children?: ReactNode }>): Entry {
  /** What makes each component that is shown render again. */
  const again = new Set<() => void>()
  const flushes = new Set<(change?: () => void) => void>()

  /**
   * What a render saw. `StrictMode` runs each render twice to find one that is not pure: the
   * second run reads the same, and is not another read.
   */
  function note<S extends object>(seen: S[], read: S) {
    const last = seen.at(-1) as Record<string, unknown> | undefined
    const twice =
      Around && last && Object.entries(read).every(([name, value]) => Object.is(last[name], value))
    if (!twice) seen.push(read)
  }

  function show(Component: () => ReactNode) {
    let rerender = () => {}
    function Shown() {
      const [, set] = useState(0)
      rerender = () => set((n) => n + 1)
      return createElement(Component)
    }
    const element = createElement(Shown)
    const view = render(Around ? createElement(Around, null, element) : element)
    const mine = () => rerender()
    again.add(mine)
    flushes.add(view.flush)
    return {
      flush: () => view.flush(),
      unmount() {
        again.delete(mine)
        flushes.delete(view.flush)
        view.unmount()
      },
    }
  }

  return {
    state(value) {
      return {
        get: () => value,
        set(next) {
          value = next
          const [flush] = flushes
          flush?.(() => {
            for (const rerender of again) rerender()
          })
        },
      }
    },
    mount<T>(api: Client, source: () => QuerySource, options?: Options<T>) {
      const seen: Seen<T>[] = []
      let query!: Query<T>
      const view = show(() => {
        query = useQuery<T>(api, source(), options as QueryOptions<T>)
        note(seen, { current: query.current, loading: query.loading, error: query.error })
        return null
      })
      const latest = () => {
        view.flush()
        return query
      }
      return {
        query: {
          refetch: () => query.refetch(),
          invalidate: () => query.invalidate(),
          set: (value) => latest().set(value as never),
          load: () => query.load(),
          stop: () => query.stop(),
          clear: () => query.clear(),
          change: (value, write) => latest().change(value as never, write),
          get stale() {
            return latest().stale
          },
          get storedAt() {
            return latest().storedAt
          },
        },
        seen,
        get last() {
          view.flush()
          return seen.at(-1)!
        },
        unmount: view.unmount,
      }
    },
    action<I, O>(api: Client, write: (input: I) => Promise<O>) {
      const seen: { pending: boolean; error: unknown }[] = []
      let run!: Action<I, O>['run']
      let reset!: () => void
      const view = show(() => {
        const state = useAction(api, write)
        run = state.run
        reset = state.reset
        note(seen, { pending: state.pending, error: state.error })
        return null
      })
      return {
        action: { run: (input: I, options?: RunOptions) => run(input, options), reset: () => reset() },
        get seen() {
          view.flush()
          return seen
        },
        unmount: view.unmount,
      }
    },
    stream<I, P, V>(api: Client, open: OpenStream<I, P>, options?: StreamOptions<P, V>) {
      const seen: SeenStream<V>[] = []
      let state!: Stream<I, V>
      const view = show(() => {
        state = (useStream as AnyStream)(api, open, options)
        note(seen, { current: state.current, pending: state.pending, error: state.error })
        return null
      })
      return {
        stream: {
          run: (input: I) => state.run(input),
          stop: () => state.stop(),
          reset: () => state.reset(),
        },
        get seen() {
          view.flush()
          return seen
        },
        unmount: view.unmount,
      }
    },
  }
}
