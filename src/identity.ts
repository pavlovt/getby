const numbers = new WeakMap<object, number>()
let count = 0

/** How many objects that are not plain `identityOf` has numbered: it grows when it sees a new one. */
export const numbered = (): number => count

/**
 * A value as text: equal text is the same call. It has to be known at once, where the value is
 * read, and the key of the cache is not (a scope or a header may be worked out later). Functions
 * do not count, because a source makes new ones each time it runs; an object that is not plain
 * (a `Blob`, a signal) counts as itself.
 */
export function identityOf(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'function') return 'f'
    return typeof value === 'string' ? JSON.stringify(value) : `${typeof value}:${String(value)}`
  }
  // Quoted, as a string is: a comma or a bracket in one would read as the next item of a list.
  if (value instanceof URL) return `url:${JSON.stringify(value.href)}`
  if (value instanceof Date) return `date:${value.getTime()}`
  if (value instanceof URLSearchParams) return `search:${JSON.stringify(String(value))}`
  if (value instanceof Headers) return `headers:${identityOf([...value].sort())}`
  if (Array.isArray(value)) return `[${value.map(identityOf).join(',')}]`
  if (isPlain(value)) {
    const fields = Object.entries(value)
      .filter(([, field]) => field !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    return `{${fields.map(([name, field]) => `${JSON.stringify(name)}:${identityOf(field)}`).join(',')}}`
  }
  if (!numbers.has(value)) numbers.set(value, ++count)
  return `#${numbers.get(value)}`
}

/** An object that is written as `{}`, and no instance of a class. */
export function isPlain(value: object): boolean {
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

/**
 * Whether two parsed answers say the same: plain objects and arrays by what is in them, a `Date`
 * by its time, anything else by itself. A refetch that brings the same keeps the object that is shown.
 */
export function sameData(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  if (a instanceof Date) return b instanceof Date && Object.is(a.getTime(), b.getTime())
  if (Array.isArray(a)) {
    return Array.isArray(b) && a.length === b.length && a.every((item, index) => sameData(item, b[index]))
  }
  if (Array.isArray(b) || !isPlain(a) || !isPlain(b)) return false
  const names = Object.keys(a)
  if (names.length !== Object.keys(b).length) return false
  return names.every(
    (name) =>
      Object.hasOwn(b, name) &&
      sameData((a as Record<string, unknown>)[name], (b as Record<string, unknown>)[name]),
  )
}
