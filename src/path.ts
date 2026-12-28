/** The values of `{id}` and the like in a path. */
export type Params = Record<string, unknown>

const NAME = /\{([^{}/?#]+)\}/g

/**
 * A path with its `{name}` filled from `params`: `/todos/{id}` and `{ id: 7 }` give `/todos/7`.
 * Only the path is filled, not the query. It throws for a name without a value, for a value that
 * would make another path of it, and for a value that the path has no place for.
 */
export function fillPath(url: string, params: Params | undefined): string {
  const end = url.search(/[?#]/)
  const path = end < 0 ? url : url.slice(0, end)
  const used = new Set<string>()
  const filled = path.replace(NAME, (_match, name: string) => {
    const value = params && Object.hasOwn(params, name) ? params[name] : undefined
    if (value === undefined || value === null) {
      throw new TypeError(`torioki: "${url}" needs \`params.${name}\`, the value of {${name}}.`)
    }
    const text = String(value)
    // A URL drops "." and takes ".." as one segment up, and an empty value leaves "//": the
    // request would go to another path than the one that was called.
    if (text === '' || text === '.' || text === '..') {
      throw new TypeError(
        `torioki: \`params.${name}\` for "${url}" cannot be empty, "." or "..": it would be another path.`,
      )
    }
    used.add(name)
    return encodeURIComponent(text)
  })
  const extra = Object.keys(params ?? {}).find((name) => !used.has(name) && params?.[name] !== undefined)
  if (extra !== undefined) {
    throw new TypeError(
      `torioki: \`params.${extra}\` has no {${extra}} in "${url}". \`params\` fills the path; the query is \`query\`.`,
    )
  }
  return end < 0 ? filled : filled + url.slice(end)
}
