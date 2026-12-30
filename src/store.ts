/**
 * Stores what was loaded for a key, or does nothing when a `set`, a `delete` or a drop of one
 * of the entry's tags happened since the claim. Without a value it only gives the claim back.
 */
export type StoreFill = (value?: string) => void | PromiseLike<void>

/**
 * Where answers are kept, as JSON text. It has the shape of `CacheStore` of Hino, so the stores of
 * `hinojs/cache` work as they are.
 */
export interface Store {
  /** The value of a key whose lifetime has not ended and none of whose tags was dropped since. */
  get(key: string): string | undefined | PromiseLike<string | undefined>
  /** Stores a value for `ttl` milliseconds, and makes the claims on the key worthless. */
  set(key: string, value: string, ttl: number, tags: readonly string[]): void | PromiseLike<void>
  /** Removes the entry, and makes the claims on the key worthless. */
  delete(key: string): void | PromiseLike<void>
  /**
   * Removes every entry with one of the tags, and makes the claims with one of them worthless.
   * `except`: not what has one of these too, which was loaded again after the same change. A store
   * that does not read it removes that as well, and it is asked for once more.
   */
  deleteTags(tags: readonly string[], except?: readonly string[]): void | PromiseLike<void>
  /** Asked before a value is loaded. The value is stored with the function it returns. */
  claim(key: string, ttl: number, tags: readonly string[]): StoreFill | PromiseLike<StoreFill>
}

/** How often entries whose lifetime has ended are looked for. */
const SWEEP_EVERY = 10_000

/**
 * Keeps answers in the memory of this process or tab. It is the default. It holds `max` entries at
 * most, 1000 by default: when it is full, the one that was not used for the longest goes.
 */
export function memoryStore(options: { max?: number } = {}): Store {
  const { max = 1000 } = options
  if (!Number.isSafeInteger(max) || max < 1) {
    throw new Error(`torioki: memoryStore(): \`max\` is ${max}. It is a number of entries, at least 1.`)
  }
  type Claim = { key: string; tags: readonly string[] }
  // In the order of use: the first one is the one that was not used for the longest.
  const entries = new Map<string, { value: string; tags: readonly string[]; end: number }>()
  const claims = new Set<Claim>()
  let sweepAt = 0

  const drop = (old: (claim: Claim) => boolean) => {
    for (const claim of claims) if (old(claim)) claims.delete(claim)
  }
  const put = (key: string, value: string, ttl: number, tags: readonly string[]) => {
    const now = Date.now()
    if (now >= sweepAt) {
      for (const [other, entry] of entries) if (entry.end <= now) entries.delete(other)
      sweepAt = now + SWEEP_EVERY
    }
    entries.delete(key)
    // Without a lifetime nothing is kept, and no other entry has to go for it.
    if (!(ttl > 0)) return
    if (entries.size >= max) entries.delete(entries.keys().next().value!)
    entries.set(key, { value, tags, end: now + ttl })
  }

  return {
    get(key) {
      const entry = entries.get(key)
      if (!entry) return undefined
      entries.delete(key)
      if (entry.end <= Date.now()) return undefined
      entries.set(key, entry)
      return entry.value
    },
    set(key, value, ttl, tags) {
      drop((claim) => claim.key === key)
      put(key, value, ttl, tags)
    },
    delete(key) {
      drop((claim) => claim.key === key)
      entries.delete(key)
    },
    deleteTags(tags, except) {
      const has = ({ tags: of }: { tags: readonly string[] }) =>
        of.some((tag) => tags.includes(tag)) && !except?.some((tag) => of.includes(tag))
      drop(has)
      for (const [key, entry] of entries) if (has(entry)) entries.delete(key)
    },
    claim(key, ttl, tags) {
      const claim = { key, tags }
      claims.add(claim)
      return (value) => {
        // Gone from the set: something was deleted while the value was being loaded.
        if (claims.delete(claim) && value !== undefined) put(key, value, ttl, tags)
      }
    },
  }
}
