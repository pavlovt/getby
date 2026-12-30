/*
 * The paths of an OpenAPI document as one object, a level for each segment, to keep in a
 * configuration: `api.get(paths.todos.$id.$, { params: { id: 7 } })`. Nothing here reads a file or
 * the network: the `torioki` command does.
 */

/** As much of an OpenAPI document as is read here. */
export interface OpenApiDocument {
  /** The paths of the API, by their templates. */
  paths?: Record<string, unknown>
}

/** A path, or the paths below a segment. `$` is the path of the segment itself. */
export interface PathGroup {
  [name: string]: string | PathGroup
}

/** How paths are put in groups: `{ strip: '/api' }`. */
export interface GroupOptions {
  /**
   * The start of the paths that is not a level of the object, such as `/api`. The paths themselves
   * keep it. Left out: the segments that every path starts with. `''` keeps every segment.
   */
  prefix?: string
}

/** How `pathsSource` writes the file of the paths. */
export interface SourceOptions extends GroupOptions {
  /** The name of the constant. `apiPaths` when left out. */
  name?: string
}

const segmentsOf = (path: string) => path.split('/').filter((segment) => segment !== '')

const camel = (text: string) =>
  text
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word !== '')
    .map((word, index) => (index === 0 ? word : word[0]!.toUpperCase() + word.slice(1)))
    .join('')

/** `sign-in` is `signIn`, and `{id}` is `$id`. A segment without a letter or a digit stays as it is. */
function nameOf(segment: string): string {
  const name = camel(segment)
  if (name === '') return segment
  return segment.includes('{') ? `$${name}` : name
}

/** The segments that every path starts with. A path is never taken whole, and a `{name}` ends it. */
function sharedPrefix(paths: readonly string[][]): string[] {
  const [first, ...others] = paths
  if (!first) return []
  let length = 0
  while (
    paths.every((path) => path.length > length + 1) &&
    !first[length]!.includes('{') &&
    others.every((path) => path[length] === first[length])
  ) {
    length++
  }
  return first.slice(0, length)
}

interface Level {
  path?: string
  /** By the name in the object, with the segment it came from. */
  below: Map<string, { segment: string; level: Level }>
}

/**
 * The paths of a document, a level for each segment:
 * `{ todos: { $: '/api/todos', $id: '/api/todos/{id}' } }`. A path without paths below it is a
 * string; one with paths below it is under `$`.
 */
export function groupPaths(document: OpenApiDocument, options: GroupOptions = {}): PathGroup {
  const paths = Object.keys(document.paths ?? {}).filter((path) => path.startsWith('/'))
  const split = paths.map(segmentsOf)
  const prefix = options.prefix === undefined ? sharedPrefix(split) : segmentsOf(options.prefix)
  const root: Level = { below: new Map() }

  paths.forEach((path, index) => {
    const segments = split[index]!
    const inside = prefix.every((segment, at) => segments[at] === segment)
    let level = root
    for (const segment of inside ? segments.slice(prefix.length) : segments) {
      // Two segments with one name, such as `a-b` and `a_b`: the second keeps its own text.
      let name = nameOf(segment)
      // `$` is the path of the level, and `__proto__` in an object is its prototype.
      const taken = () =>
        name === '$' ||
        name === '__proto__' ||
        (level.below.has(name) && level.below.get(name)!.segment !== segment)
      if (taken()) name = segment
      while (taken()) name += '_'
      let next = level.below.get(name)
      if (!next) {
        next = { segment, level: { below: new Map() } }
        level.below.set(name, next)
      }
      level = next.level
    }
    // `/todos` and `/todos/` are one place: the second is beside the first, under its own text.
    if (level.path === undefined) level.path = path
    else if (level.path !== path)
      level.below.set(uniqueName(level, path), { segment: path, level: { path, below: new Map() } })
  })

  const shape = (level: Level): string | PathGroup => {
    if (level.below.size === 0) return level.path ?? {}
    const group: PathGroup = {}
    if (level.path !== undefined) group.$ = level.path
    for (const [name, { level: below }] of level.below) group[name] = shape(below)
    return group
  }
  const shaped = shape(root)
  return typeof shaped === 'string' ? { $: shaped } : shaped
}

function uniqueName(level: Level, path: string): string {
  let name = `$${path.endsWith('/') ? '/' : path}`
  while (level.below.has(name)) name += '_'
  return name
}

const IDENTIFIER = /^[\p{ID_Start}$_][\p{ID_Continue}$]*$/u
/** What would end a line of the file, or the text. */
const ESCAPED: Record<string, string> = {
  '\\': '\\\\',
  "'": "\\'",
  '\n': '\\n',
  '\r': '\\r',
  '\u2028': '\\u2028',
  '\u2029': '\\u2029',
}
const quote = (text: string) => `'${text.replace(/[\\'\n\r\u2028\u2029]/g, (one) => ESCAPED[one]!)}'`
const key = (name: string) => (IDENTIFIER.test(name) ? name : quote(name))

function write(group: PathGroup, indent: string): string {
  const lines = Object.entries(group).map(([name, value]) => {
    const text = typeof value === 'string' ? quote(value) : write(value, `${indent}  `)
    return `${indent}  ${key(name)}: ${text},\n`
  })
  return lines.length === 0 ? '{}' : `{\n${lines.join('')}${indent}}`
}

/** The words that cannot name a constant of a module. */
const RESERVED = new Set(
  (
    'arguments await break case catch class const continue debugger default delete do else enum eval export ' +
    'extends false finally for function if implements import in instanceof interface let new null package ' +
    'private protected public return static super switch this throw true try typeof var void while with yield'
  ).split(' '),
)

/** The TypeScript file of `groupPaths`: a constant whose values keep their text as their type. */
export function pathsSource(document: OpenApiDocument, options: SourceOptions = {}): string {
  const name = options.name ?? 'apiPaths'
  if (!IDENTIFIER.test(name) || RESERVED.has(name))
    throw new TypeError(`torioki: "${name}" cannot be the name of a constant.`)
  return (
    '// Written by `torioki paths` from an OpenAPI document. Do not change it by hand: run the command again.\n' +
    `export const ${name} = ${write(groupPaths(document, options), '')} as const\n`
  )
}

/** The paths that a file written by `pathsSource` has, to say what is new and what is gone. */
export function pathsIn(source: string): string[] {
  const found: string[] = []
  for (const match of source.matchAll(/:\s*(['"])(\/(?:(?!\1)[^\\\n]|\\.)*)\1/g)) {
    // One pass, so that `\\n` stays a backslash and an `n`.
    found.push(
      match[2]!.replace(/\\(?:u([\da-fA-F]{4})|(.))/g, (_, code?: string, one?: string) =>
        code
          ? String.fromCharCode(Number.parseInt(code, 16))
          : one === 'n'
            ? '\n'
            : one === 'r'
              ? '\r'
              : one!,
      ),
    )
  }
  return found
}
