/*
 * What the writes of a server action dropped, as the text of a cookie. No entry exports this file:
 * `torioki/next` writes it and `torioki/next/client` reads it, both of one version.
 */
import type { Invalidation, Tag } from './cache.js'

/** What the name of such a cookie begins with. After it: an id, another for each action. */
export const COOKIE = 'torioki-drops-'
/**
 * For how many seconds the browser has it. The page takes it when the action has ended there, which is
 * after Next.js has rendered the page again, and that takes as long as its slowest query.
 */
export const SECONDS = 60
/** The longest text. A cookie goes along with every request, and a browser takes about 4000 characters. */
const LONGEST = 1000
/** How much all of them may be: a server refuses a request whose headers are longer than about 16,000. */
const MOST = 4000
/** Everything. */
const ALL = '*'

/**
 * The names of drops of one client without its namespace and the origin of the server, which are the
 * server's own: `/todos` with all below it, `=/todos` alone, `#name` of `tags`, `*` for everything.
 * What is of another origin than `home` is left out: the page need not learn which addresses the
 * server calls.
 */
export function namesOf(namespace: string, home: string, tags: Iterable<string>): Set<string> {
  const names = new Set<string>()
  for (const tag of tags) {
    if (tag === namespace) names.add(ALL)
    const [, kind, rest = ''] = /^(under|exact|tag):(.*)$/s.exec(tag.slice(namespace.length + 1)) ?? []
    if (kind === 'tag') names.add(`#${rest}`)
    if (kind !== 'under' && kind !== 'exact') continue
    const path = rest.slice(home.length)
    if (!rest.startsWith(home) || (path !== '' && !path.startsWith('/'))) continue
    names.add(`${kind === 'exact' ? '=' : ''}${path || '/'}`)
  }
  return names
}

/**
 * The text of the cookie for the names of one action, of all its clients. `others` are the texts that
 * the browser still has of other actions.
 */
export function written(names: ReadonlySet<string>, others: readonly string[] = []): string | undefined {
  if (names.size === 0) return undefined
  if (names.has(ALL)) return ALL
  const text = JSON.stringify([...names])
  // Too much to name: all of it, which leaves nothing old.
  const sum = [text, ...others].reduce((length, one) => length + encodeURIComponent(one).length, 0)
  return encodeURIComponent(text).length > LONGEST || sum > MOST ? ALL : text
}

/** The tag of a name that `nameOfTag` of `cache.ts` made. Throws for a list that is none. */
function tagOf(name: string): Tag {
  if (!name.startsWith('~[')) return name.replace(/^~(?=~+\[)/, '')
  const list = JSON.parse(name.slice(1))
  if (list.length === 0) throw new TypeError('An empty list.')
  return list
}

/** What `invalidate` takes for such a text: `'all'`, a list, or nothing for what is not one. */
export function read(text: string, home: string): 'all' | Invalidation[] | undefined {
  if (text === ALL) return 'all'
  let names: unknown
  const tags = new Map<string, Tag>()
  try {
    names = JSON.parse(text)
    if (!Array.isArray(names) || !names.every((name) => typeof name === 'string')) return undefined
    for (const name of names) if (name.startsWith('#')) tags.set(name, tagOf(name.slice(1)))
  } catch {
    return undefined
  }
  return (names as string[]).map((name): Invalidation => {
    const tag = tags.get(name)
    if (tag !== undefined) return { tags: [tag] }
    // Joined to the origin as text: `//host/x` is a path here too.
    return name.startsWith('=') ? { exact: new URL(home + name.slice(1)) } : new URL(home + name)
  })
}
