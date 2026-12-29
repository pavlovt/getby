'use client'

/**
 * torioki in Next.js, for the browser: what the writes of a server action dropped on the server is
 * dropped here too. The client of the request sends it, with `actionDrops: true` of `requestClient`.
 */
import { useEffect } from 'react'
import { type Client, homeOf, type TypedClient } from './client.js'
import { COOKIE, read } from './next-drops.js'

/** For each client, the actions whose drops it has taken: their cookies stay for a few seconds. */
const taken = new WeakMap<object, Set<string>>()

/**
 * Drops in `api` what the server actions that have just ended dropped on the server, so that what
 * is shown of it loads again. For an action that is called by hand: `await rename(id, title)` and
 * then `await takeActionDrops(api)`. For a form there is `useActionDrops`. It never rejects.
 */
export async function takeActionDrops(api: Client | TypedClient<any>): Promise<void> {
  if (typeof document === 'undefined') return
  const seen = taken.get(api) ?? new Set<string>()
  taken.set(api, seen)
  const now = new Set<string>()
  const drops: Promise<void>[] = []
  for (const pair of document.cookie.split('; ')) {
    const [name = '', value = ''] = pair.split('=', 2)
    if (!name.startsWith(COOKIE)) continue
    now.add(name)
    if (seen.has(name)) continue
    // Not removed: another tab, whose action it may be, has to find it too.
    seen.add(name)
    try {
      const found = read(decodeURIComponent(value), homeOf(api))
      if (found) drops.push((api as Client).invalidate(found === 'all' ? undefined : found))
    } catch (error) {
      console.error(error)
    }
  }
  // A cookie that has gone does not come back.
  for (const name of seen) if (!now.has(name)) seen.delete(name)
  for (const ended of await Promise.allSettled(drops)) {
    if (ended.status === 'rejected') console.error(ended.reason)
  }
}

/**
 * The same for a form: `const [state, run, pending] = useActionState(rename, {})` and then
 * `useActionDrops(api, pending)`. It takes the drops when the action has ended, also when the action
 * led to another page and the form goes with it.
 */
export function useActionDrops(api: Client | TypedClient<any>, pending: boolean): void {
  useEffect(() => {
    if (pending) return () => void takeActionDrops(api)
  }, [api, pending])
}
