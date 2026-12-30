import { type OpenApiDocument, pathsIn, pathsSource } from './openapi.js'

/*
 * The `torioki` command, without the machine it runs on: `bin/torioki.mjs` gives it the files, the
 * network and the terminal.
 */

/** What the command needs of where it runs. */
export interface CommandIo {
  /** The text of a file, or nothing when there is no such file. */
  read(path: string): Promise<string | undefined>
  write(path: string, text: string): Promise<void>
  fetch(url: string, init: { headers: Record<string, string> }): Promise<Response>
  /** A line of the result. */
  print(text: string): void
  /** A line for the person, not part of the result. */
  note(text: string): void
}

export const HELP = `torioki paths <document> [options]

Writes the paths of an OpenAPI document as one object, a level for each segment, to keep in a
configuration: api.get(apiPaths.todos.$id.$, { params: { id: 7 } }).

  <document>          A JSON file, or the URL of one: https://api.example.com/openapi.json
  -o, --output <file> The file to write. Without it, the result is printed.
  --check             Writes nothing, and fails when <file> is not what would be written.
  --name <name>       The name of the constant. Default: apiPaths
  --prefix <path>     The start of the paths that is not a level, such as /api.
                      Default: the segments that every path starts with. '' keeps them all.
  -H, --header <line> A header for the request of a URL, as 'authorization: Bearer ...'.
  -h, --help          This text.
`

class Usage extends Error {}

interface Asked {
  document: string
  output?: string
  check: boolean
  name?: string
  prefix?: string
  headers: Record<string, string>
}

function parse(args: readonly string[]): Asked | 'help' {
  const asked: Asked = { document: '', check: false, headers: {} }
  const rest: string[] = []
  for (let at = 0; at < args.length; at++) {
    const [flag, inline] = args[at]!.startsWith('--') ? splitOnce(args[at]!, '=') : [args[at]!, undefined]
    const value = () => {
      const given = inline ?? args[++at]
      // Such as `-o $FILE --check` with nothing in `FILE`: a check would write a file of that name.
      if (given === undefined || (inline === undefined && given.startsWith('--')))
        throw new Usage(`${flag} needs a value.`)
      return given
    }
    if (flag === '-h' || flag === '--help') return 'help'
    if (flag === '--check') {
      if (inline !== undefined) throw new Usage('--check takes no value.')
      asked.check = true
    } else if (flag === '-o' || flag === '--output') asked.output = value()
    else if (flag === '--name') asked.name = value()
    else if (flag === '--prefix') asked.prefix = value()
    else if (flag === '-H' || flag === '--header') {
      const [name, text] = splitOnce(value(), ':')
      if (text === undefined || name.trim() === '') throw new Usage('A header is written as "name: value".')
      asked.headers[name.trim().toLowerCase()] = text.trim()
    } else if (flag.startsWith('-') && flag !== '-') throw new Usage(`There is no option ${flag}.`)
    else rest.push(flag)
  }
  const [command, document, ...more] = rest
  if (command === undefined) return 'help'
  if (command !== 'paths') throw new Usage(`There is no command "${command}". The command is: paths`)
  if (document === undefined) throw new Usage('Which document? Give a JSON file or its URL.')
  if (more.length > 0) throw new Usage(`One document at a time: "${more[0]}" is too much.`)
  if (asked.check && asked.output === undefined)
    throw new Usage('--check needs the file to check: -o <file>.')
  asked.document = document
  return asked
}

function splitOnce(text: string, at: string): [string, string | undefined] {
  const index = text.indexOf(at)
  return index < 0 ? [text, undefined] : [text.slice(0, index), text.slice(index + 1)]
}

async function load(asked: Asked, io: CommandIo): Promise<OpenApiDocument> {
  const { document } = asked
  let text: string | undefined
  if (/^https?:\/\//i.test(document)) {
    const response = await io.fetch(document, { headers: { accept: 'application/json', ...asked.headers } })
    if (!response.ok) throw new Error(`${document} answered ${response.status}.`)
    text = await response.text()
  } else {
    text = await io.read(document)
    if (text === undefined) throw new Error(`There is no file ${document}.`)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error(`${document} is not JSON. An OpenAPI document in YAML has to be made JSON first.`)
  }
  const paths = (parsed as OpenApiDocument | null)?.paths
  if (typeof paths !== 'object' || paths === null || Array.isArray(paths)) {
    throw new Error(`${document} has no \`paths\`: it is not an OpenAPI document.`)
  }
  return parsed as OpenApiDocument
}

/** A text of the file, in either kind of quotes. */
const TEXT = /('(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*")/

/**
 * Two files say the same when they differ only in what a formatter changes: the spaces, commas and
 * semicolons between the texts, and the quotes around them. What is in a text is a part of a path.
 */
const essence = (source: string) =>
  source
    .split(TEXT)
    .map((part, index) =>
      // `split` puts what the group found at every second place.
      index % 2
        ? JSON.stringify(
            part.slice(1, -1).replace(/\\(.)/g, (all, one: string) => (/['"]/.test(one) ? one : all)),
          )
        : part
            .replace(/\s+/g, '')
            .replace(/,(?=[}\]])/g, '')
            .replaceAll(';', ''),
    )
    .join('')

/**
 * Runs the command, and gives the exit code: 0, 1 when `--check` finds the file behind the
 * document or something fails, 2 when the command was not written right.
 */
export async function run(args: readonly string[], io: CommandIo): Promise<number> {
  try {
    const asked = parse(args)
    if (asked === 'help') {
      io.print(HELP)
      return 0
    }
    const source = pathsSource(await load(asked, io), { name: asked.name, prefix: asked.prefix })
    if (asked.output === undefined) {
      io.print(source)
      return 0
    }
    const present = await io.read(asked.output)
    const same = present !== undefined && essence(present) === essence(source)
    if (!asked.check) {
      if (present?.replaceAll('\r\n', '\n') === source) io.note(`torioki: ${asked.output} is up to date.`)
      else {
        await io.write(asked.output, source)
        io.note(`torioki: wrote ${asked.output}, ${pathsIn(source).length} paths.`)
      }
      return 0
    }
    if (same) {
      io.note(`torioki: ${asked.output} is up to date.`)
      return 0
    }
    if (present === undefined) io.note(`torioki: there is no ${asked.output} yet.`)
    else {
      const [old, now] = [new Set(pathsIn(present)), new Set(pathsIn(source))]
      const added = [...now].filter((path) => !old.has(path))
      const gone = [...old].filter((path) => !now.has(path))
      io.note(`torioki: ${asked.output} is behind the document.`)
      for (const path of added) io.note(`  + ${path}`)
      for (const path of gone) io.note(`  - ${path}`)
      if (added.length + gone.length === 0)
        io.note('  The paths are the same; their names or their order changed.')
    }
    io.note('Run the command again without --check.')
    return 1
  } catch (error) {
    if (error instanceof Usage) {
      io.note(`torioki: ${error.message}\n\n${HELP}`)
      return 2
    }
    io.note(`torioki: ${error instanceof Error ? error.message : String(error)}`)
    return 1
  }
}
