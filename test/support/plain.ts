import type { Client } from '../../src/index.js'
import {
  type CreateSubscriber,
  createQuery,
  type Query,
  type QueryOptions,
  type QuerySource,
} from '../../src/reactive.js'
import type { Entry, Seen } from '../contract.js'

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
    mount<T>(api: Client, source: () => QuerySource, options?: QueryOptions<T>) {
      const q: Query<T> = query<T>(api, source, options)
      const seen: Seen<T>[] = []
      const reader: Reader = {
        again() {
          const before = reading
          reading = reader
          try {
            seen.push({ current: q.current, loading: q.loading, error: q.error })
          } finally {
            reading = before
          }
        },
        leave: [],
      }
      mounted.add(reader)
      reader.again()
      return {
        query: q,
        seen,
        get last() {
          return seen.at(-1)!
        },
        unmount() {
          mounted.delete(reader)
          reader.again = () => {}
          for (const leave of reader.leave.splice(0)) leave()
        },
      }
    },
  }
}
