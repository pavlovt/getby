import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { type CommandIo, run } from '../src/command.js'
import { groupPaths, pathsIn, pathsSource } from '../src/openapi.js'

const doc = (...paths: string[]) => ({ paths: Object.fromEntries(paths.map((path) => [path, {}])) })

const shown = doc(
  '/api/sign-in',
  '/api/me',
  '/api/todos',
  '/api/todos/{id}',
  '/api/todos/{id}/comments',
  '/api/users/{userId}/avatar',
)

const HEAD =
  '// Written by `torioki paths` from an OpenAPI document. Do not change it by hand: run the command again.\n'

describe('the paths of a document', () => {
  it('are one object, a level for each segment', () => {
    expect(groupPaths(shown)).toEqual({
      signIn: '/api/sign-in',
      me: '/api/me',
      todos: { $: '/api/todos', $id: { $: '/api/todos/{id}', comments: '/api/todos/{id}/comments' } },
      users: { $userId: { avatar: '/api/users/{userId}/avatar' } },
    })
  })

  it('leave out what every path starts with, or what is named', () => {
    expect(groupPaths(doc('/api/me', '/api/todos'), { prefix: '' })).toEqual({
      api: { me: '/api/me', todos: '/api/todos' },
    })
    expect(groupPaths(doc('/api/v1/me', '/api/v1/todos'), { prefix: '/api' })).toEqual({
      v1: { me: '/api/v1/me', todos: '/api/v1/todos' },
    })
    // A path outside the prefix keeps all its segments.
    expect(groupPaths(doc('/api/me', '/health'), { prefix: '/api' })).toEqual({
      me: '/api/me',
      health: '/health',
    })
    expect(groupPaths(doc('/me', '/todos'))).toEqual({ me: '/me', todos: '/todos' })
    expect(groupPaths(doc('/api/me'))).toEqual({ me: '/api/me' })
  })

  it('never take a path whole, or a {name}, for the shared start', () => {
    expect(groupPaths(doc('/api', '/api/me'))).toEqual({ api: { $: '/api', me: '/api/me' } })
    expect(groupPaths(doc('/{tenant}/a', '/{tenant}/b'))).toEqual({
      $tenant: { a: '/{tenant}/a', b: '/{tenant}/b' },
    })
    expect(groupPaths(doc('/'))).toEqual({ $: '/' })
    expect(groupPaths(doc('/', '/a'))).toEqual({ $: '/', a: '/a' })
    expect(groupPaths({})).toEqual({})
  })

  it('are named by their segments', () => {
    const names = doc('/x/user_profile', '/x/2fa', '/x/{user-id}.json', '/x/items:batchGet', '/x/~')
    expect(groupPaths(names, { prefix: '/x' })).toEqual({
      userProfile: '/x/user_profile',
      '2fa': '/x/2fa',
      $userIdJson: '/x/{user-id}.json',
      itemsBatchGet: '/x/items:batchGet',
      '~': '/x/~',
    })
  })

  it('keep two segments with one name apart, and a path with and without its last slash', () => {
    expect(groupPaths(doc('/x/a-b', '/x/a_b', '/x/c', '/x/c/'), { prefix: '/x' })).toEqual({
      aB: '/x/a-b',
      a_b: '/x/a_b',
      c: { $: '/x/c', '$/': '/x/c/' },
    })
  })

  it('skip what is not a path', () => {
    expect(groupPaths({ paths: { '/a': {}, 'x-note': {} } })).toEqual({ a: '/a' })
  })

  it('are written as a constant whose values keep their text', () => {
    const source = pathsSource(doc("/api/it's", '/api/2fa/{id}', '/api/todos', '/api/todos/{id}'), {
      name: 'routes',
    })
    expect(source).toBe(`${HEAD}export const routes = {
  itS: '/api/it\\'s',
  '2fa': {
    $id: '/api/2fa/{id}',
  },
  todos: {
    $: '/api/todos',
    $id: '/api/todos/{id}',
  },
} as const
`)
    expect(pathsIn(source)).toEqual(["/api/it's", '/api/2fa/{id}', '/api/todos', '/api/todos/{id}'])
    expect(pathsSource({})).toBe(`${HEAD}export const apiPaths = {} as const\n`)
    expect(() => pathsSource(doc('/a'), { name: 'a-b' })).toThrow('cannot be the name')
  })

  it('of the example are what its file has', () => {
    const read = (file: string) => readFileSync(`examples/openapi/${file}`, 'utf8')
    expect(read('api-paths.ts').replaceAll('\r\n', '\n')).toBe(pathsSource(JSON.parse(read('openapi.json'))))
  })
})

describe('torioki paths', () => {
  /** The command with files, answers of the network and what it said. */
  function machine(files: Record<string, string> = {}, answers: Record<string, Response> = {}) {
    const printed: string[] = []
    const noted: string[] = []
    const asked: { url: string; headers: Record<string, string> }[] = []
    const io: CommandIo = {
      read: async (path) => files[path],
      write: async (path, text) => {
        files[path] = text
      },
      fetch: async (url, init) => {
        asked.push({ url, headers: init.headers })
        return answers[url] ?? new Response('', { status: 404 })
      },
      print: (text) => void printed.push(text),
      note: (text) => void noted.push(text),
    }
    return { files, printed, noted, asked, run: (...args: string[]) => run(args, io) }
  }

  const json = JSON.stringify(doc('/api/me', '/api/todos'))
  const written = `${HEAD}export const apiPaths = {\n  me: '/api/me',\n  todos: '/api/todos',\n} as const\n`

  it('prints the file, or writes it', async () => {
    const m = machine({ 'openapi.json': json })
    expect(await m.run('paths', 'openapi.json')).toBe(0)
    expect(m.printed).toEqual([written])
    expect(await m.run('paths', 'openapi.json', '-o', 'src/api-paths.ts')).toBe(0)
    expect(m.files['src/api-paths.ts']).toBe(written)
    expect(m.noted).toEqual(['torioki: wrote src/api-paths.ts, 2 paths.'])
    // A second time there is nothing to write.
    expect(await m.run('paths', 'openapi.json', '--output=src/api-paths.ts')).toBe(0)
    expect(m.noted[1]).toBe('torioki: src/api-paths.ts is up to date.')
  })

  it('takes a name and a prefix', async () => {
    const m = machine({ 'openapi.json': json })
    expect(await m.run('paths', 'openapi.json', '--name', 'routes', '--prefix', '')).toBe(0)
    expect(m.printed[0]).toContain("export const routes = {\n  api: {\n    me: '/api/me',")
  })

  it('reads the document of a URL, with the headers it is given', async () => {
    const url = 'https://api.example.com/openapi.json'
    const m = machine({}, { [url]: new Response(json) })
    expect(await m.run('paths', url, '-H', 'Authorization: Bearer abc', '-o', 'paths.ts')).toBe(0)
    expect(m.files['paths.ts']).toBe(written)
    expect(m.asked).toEqual([{ url, headers: { accept: 'application/json', authorization: 'Bearer abc' } }])
  })

  it('checks a file without writing it', async () => {
    const m = machine({ 'openapi.json': json, 'paths.ts': written })
    expect(await m.run('paths', 'openapi.json', '-o', 'paths.ts', '--check')).toBe(0)

    m.files['openapi.json'] = JSON.stringify(doc('/api/me', '/api/todos/{id}', '/api/users'))
    expect(await m.run('paths', 'openapi.json', '-o', 'paths.ts', '--check')).toBe(1)
    expect(m.files['paths.ts']).toBe(written)
    expect(m.noted.slice(1)).toEqual([
      'torioki: paths.ts is behind the document.',
      '  + /api/todos/{id}',
      '  + /api/users',
      '  - /api/todos',
      'Run the command again without --check.',
    ])
  })

  it('takes a file that a formatter has changed for the same', async () => {
    const formatted = `export const apiPaths = {\r\n\tme: "/api/me",\r\n\ttodos: "/api/todos"\r\n} as const;\r\n`
    const m = machine({ 'openapi.json': json, 'paths.ts': `${HEAD}${formatted}` })
    expect(await m.run('paths', 'openapi.json', '-o', 'paths.ts', '--check')).toBe(0)
  })

  // As after a formatter, and yet other paths: what is in the text of a path counts.
  it('fails a check of a file whose paths differ in a space, a `;` or a comma only', async () => {
    const paths = ['/api/a;b', '/api/a b', '/api/ab', '/api/a,}', '/api/a}', "/api/a'b", '/api/a"b']
    for (const old of paths) {
      for (const now of paths) {
        const m = machine({
          'openapi.json': JSON.stringify(doc(now, '/api/c')),
          'paths.ts': pathsSource(doc(old, '/api/c'), { name: 'apiPaths' }),
        })
        const code = await m.run('paths', 'openapi.json', '-o', 'paths.ts', '--check')
        expect([old, now, code]).toEqual([old, now, old === now ? 0 : 1])
      }
    }
  })

  it('takes a quote that a formatter has written in another way for the same', async () => {
    const m = machine({
      'openapi.json': JSON.stringify(doc("/api/a'b", '/api/c')),
      'paths.ts': `${HEAD}export const apiPaths = { aB: "/api/a'b", c: "/api/c" } as const`,
    })
    expect(await m.run('paths', 'openapi.json', '-o', 'paths.ts', '--check')).toBe(0)
  })

  it('takes no option for the value of another', async () => {
    const m = machine({ 'openapi.json': json })
    for (const flag of ['-o', '--output', '--name', '--prefix', '-H']) {
      const before = m.noted.length
      expect(await m.run('paths', 'openapi.json', flag, '--check')).toBe(2)
      expect(m.noted[before]).toContain(`${flag} needs a value.`)
    }
    expect(Object.keys(m.files)).toEqual(['openapi.json'])
    // With `=` the value is said beyond doubt.
    expect(await m.run('paths', 'openapi.json', '--output=--paths.ts')).toBe(0)
    expect(m.files['--paths.ts']).toBe(written)
  })

  it('fails a check of a file that is not there, or whose names changed', async () => {
    const m = machine({ 'openapi.json': json, 'paths.ts': written.replace('apiPaths', 'routes') })
    expect(await m.run('paths', 'openapi.json', '-o', 'missing.ts', '--check')).toBe(1)
    expect(m.noted[0]).toBe('torioki: there is no missing.ts yet.')
    expect(await m.run('paths', 'openapi.json', '-o', 'paths.ts', '--check')).toBe(1)
    expect(m.noted).toContain('  The paths are the same; their names or their order changed.')
  })

  it('says what is wrong with the document', async () => {
    const url = 'https://api.example.com/openapi.json'
    const m = machine(
      { 'text.json': 'openapi: 3.1.0', 'other.json': '{"a":1}' },
      { [url]: new Response('', { status: 401 }) },
    )
    expect(await m.run('paths', 'none.json')).toBe(1)
    expect(await m.run('paths', 'text.json')).toBe(1)
    expect(await m.run('paths', 'other.json')).toBe(1)
    expect(await m.run('paths', url)).toBe(1)
    expect(m.noted).toEqual([
      'torioki: There is no file none.json.',
      'torioki: text.json is not JSON. An OpenAPI document in YAML has to be made JSON first.',
      'torioki: other.json has no `paths`: it is not an OpenAPI document.',
      `torioki: ${url} answered 401.`,
    ])
    expect(m.printed).toEqual([])
  })

  it('says how it is written', async () => {
    const m = machine({ 'openapi.json': json })
    expect(await m.run('--help')).toBe(0)
    expect(await m.run()).toBe(0)
    expect(m.printed[0]).toContain('torioki paths <document> [options]')
    for (const [args, message] of [
      [['types', 'openapi.json'], 'There is no command "types".'],
      [['paths'], 'Which document?'],
      [['paths', 'a.json', 'b.json'], 'One document at a time'],
      [['paths', 'openapi.json', '--check'], '--check needs the file to check'],
      [['paths', 'openapi.json', '-o'], '-o needs a value.'],
      [['paths', 'openapi.json', '--fast'], 'There is no option --fast.'],
      [['paths', 'openapi.json', '-H', 'nothing'], 'A header is written as'],
    ] as const) {
      const before = m.noted.length
      expect(await m.run(...args)).toBe(2)
      expect(m.noted[before]).toContain(message)
    }
  })
})

describe('after the audit', () => {
  const HOSTILE = doc('/api/__proto__/x', '/api/a\rb', '/api/c\u2028d', '/api/e\u2029f', '/api/g\\\\nh')

  // Alone it is `proto`. Beside a segment `proto` the second keeps its own text.
  it('keeps a segment `__proto__` beside `proto`, in the object and in the file', () => {
    const paths = ['/api/__proto__/x', '/api/proto/a', '/api/y']
    const both = doc(paths[1]!, paths[0]!, paths[2]!)
    expect(Object.keys(groupPaths(both))).toHaveLength(3)
    const source = pathsSource(both)
    expect(source).not.toMatch(/\b__proto__:/)
    expect(pathsIn(source).sort()).toEqual(paths)
  })

  it('writes what ends a line as an escape, and reads it back', () => {
    const source = pathsSource(HOSTILE)
    expect(source.split(/\r|\u2028|\u2029/)).toHaveLength(1)
    expect(pathsIn(source).sort()).toEqual(Object.keys(HOSTILE.paths).sort())
  })

  it('refuses a reserved word as the name of the constant', () => {
    for (const name of ['class', 'default', 'new', 'await'])
      expect(() => pathsSource(doc('/a'), { name })).toThrow(TypeError)
  })

  it('takes no value for `--check`, and no list for the paths', async () => {
    const noted: string[] = []
    const io: CommandIo = {
      read: async () => '{"paths":[]}',
      write: async () => {},
      fetch: async () => new Response(),
      print: () => {},
      note: (text) => void noted.push(text),
    }
    expect(await run(['paths', 'openapi.json', '-o', 'a.ts', '--check=false'], io)).toBe(2)
    expect(noted[0]).toContain('--check takes no value.')
    expect(await run(['paths', 'openapi.json'], io)).toBe(1)
    expect(noted[1]).toBe('torioki: openapi.json has no `paths`: it is not an OpenAPI document.')
  })
})
