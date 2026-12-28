import type { Client } from '../../src/index.js'
import {
  type CreateSubscriber,
  createAction,
  createQuery,
  type Query,
  type QueryOptions,
  type QuerySource,
} from '../../src/reactive.js'
import type { Entry, Options, Seen } from '../contract.js'

/**
 * `torioki/reactive` with no framework: a `createSubscriber` and readers for it, written here.
 * A reader runs again after every update and after every change of state. As Svelte does, it
 * refuses an update while a value is being read.
 */
export function plain(): Entry {
  interface Reader {
    again(): void
    leave: (() => void)[]
  }
  let reading: Reader | undefined
  const mounted = new Set<Reader>()

  const createSubscriber: CreateSubscriber = (start) => {
    const readers = new Set<Reader>()
    let stop: (() => void) | undefined
    const update = () => {
      if (reading) throw new Error('an update while a value is read')
      for (const reader of [...readers]) reader.again()
    }
    return () => {
      const reader = reading
      if (!reader || readers.has(reader)) return
      readers.add(reader)
      if (readers.size === 1) stop = start(update)
      reader.leave.push(() => {
        readers.delete(reader)
        if (readers.size > 0) return
        stop?.()
        stop = undefined
      })
    }
  }
  const query = createQuery(createSubscriber)
  const action = createAction(createSubscriber)

  /** Runs `read` as a component that is shown does: now, and after every update. */
  const reader = (read: () => void) => {
    const own: Reader = {
      again() {
        const before = reading
        reading = own
        try {
          read()
        } finally {
          reading = before
        }
      },
      leave: [],
    }
    mounted.add(own)
    own.again()
    return () => {
      mounted.delete(own)
      own.again = () => {}
      for (const leave of own.leave.splice(0)) leave()
    }
  }

  return {
    state(value) {
      return {
        get: () => value,
        set(next) {
          value = next
          for (const reader of [...mounted]) reader.again()
        },
      }
    },
    mount<T>(api: Client, source: () => QuerySource, options?: Options<T>) {
      const q: Query<T> = query<T>(api, source, options as QueryOptions<T>)
      const seen: Seen<T>[] = []
      const unmount = reader(() => {
        seen.push({ current: q.current, loading: q.loading, error: q.error })
      })
      return {
        query: q,
        seen,
        get last() {
          return seen.at(-1)!
        },
        unmount,
      }
    },
    action<I, O>(api: Client, write: (input: I) => Promise<O>) {
      const state = action(api, write)
      const seen: { pending: boolean; error: unknown }[] = []
      const unmount = reader(() => {
        seen.push({ pending: state.pending, error: state.error })
      })
      return { action: state, seen, unmount }
    },
  }
}
