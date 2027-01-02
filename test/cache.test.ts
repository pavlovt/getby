import { describe, expect, it } from 'vitest'
import {
  addConditions,
  dropTags,
  type Entry,
  entryHeaders,
  entryResponse,
  hashBody,
  isFresh,
  keyOf,
  keyUrl,
  MAX_TTL,
  parseEntry,
  storable,
  tagsOf,
  ttlOf,
  variedOf,
  writeTags,
} from '../src/cache.js'

const rules = { shared: true, maxBodySize: 100 }
const answer = (headers: Record<string, string> = {}, status = 200, body: string | null = 'x') =>
  new Response(body, { status, headers })
const typed = (type: string) => answer({ 'content-type': type })

const entry: Entry = {
  v: 1,
  url: 'http://test/a',
  status: 200,
  statusText: 'OK',
  headers: [['content-type', 'application/json']],
  body: '{"a":1}',
  storedAt: 1000,
}

describe('what may be stored', () => {
  it.each([200, 201, 299])('a status of %s', (status) => {
    expect(storable(answer({ 'content-type': 'text/plain' }, status), 'GET', rules)).toBe(true)
  })

  it.each([206, 301, 400, 404, 500])('not a status of %s', (status) => {
    const response = new Response(status === 301 ? null : 'x', {
      status,
      headers: { 'content-type': 'text/plain' },
    })
    expect(storable(response, 'GET', rules)).toBe(false)
  })

  it.each([
    'application/json',
    'application/json; charset=utf-8',
    'application/problem+json',
    'application/vnd.api+json',
    'text/plain',
    'text/html; charset=UTF-8',
    'text/csv',
    'application/xml',
    'application/atom+xml',
    'image/svg+xml',
  ])('the content type %s', (type) => {
    expect(storable(typed(type), 'GET', rules)).toBe(true)
  })

  it.each([
    'text/event-stream',
    'application/x-ndjson',
    'application/jsonl',
    'application/octet-stream',
    'image/png',
    'application/pdf',
    'multipart/form-data; boundary=x',
    'application/jsonp',
  ])('not the content type %s', (type) => {
    expect(storable(typed(type), 'GET', rules)).toBe(false)
  })

  it('not a body without a content type', () => {
    expect(storable(new Response(new Uint8Array([1])), 'GET', rules)).toBe(false)
  })

  it('not text in another charset: it is kept as it was read, as UTF-8', () => {
    expect(storable(typed('text/html; charset=windows-1251'), 'GET', rules)).toBe(false)
    expect(storable(typed('text/html; charset="utf-8"'), 'GET', rules)).toBe(true)
  })

  it('an answer without a body, whatever its type', () => {
    expect(storable(answer({}, 204, null), 'GET', rules)).toBe(true)
    expect(storable(answer({}, 200, null), 'GET', rules)).toBe(true)
    expect(storable(answer({ 'content-type': 'image/png' }, 200, null), 'HEAD', rules)).toBe(true)
  })

  it('not a content-length above maxBodySize', () => {
    expect(storable(answer({ 'content-type': 'text/plain', 'content-length': '100' }), 'GET', rules)).toBe(
      true,
    )
    expect(storable(answer({ 'content-type': 'text/plain', 'content-length': '101' }), 'GET', rules)).toBe(
      false,
    )
  })

  it('not with Cache-Control: no-store, shared or not', () => {
    const headers = { 'content-type': 'text/plain', 'cache-control': 'max-age=0, No-Store' }
    expect(storable(answer(headers), 'GET', rules)).toBe(false)
    expect(storable(answer(headers), 'GET', { ...rules, shared: false })).toBe(false)
  })

  it('not with Set-Cookie or Cache-Control: private when shared', () => {
    const cookie = { 'content-type': 'text/plain', 'set-cookie': 'a=1' }
    const personal = { 'content-type': 'text/plain', 'cache-control': 'private, max-age=60' }
    expect(storable(answer(cookie), 'GET', rules)).toBe(false)
    expect(storable(answer(personal), 'GET', rules)).toBe(false)
    expect(storable(answer(cookie), 'GET', { ...rules, shared: false })).toBe(true)
    expect(storable(answer(personal), 'GET', { ...rules, shared: false })).toBe(true)
  })
})

describe('the entry', () => {
  it('is read from JSON text, and anything else is a miss', () => {
    expect(parseEntry(JSON.stringify(entry))).toEqual(entry)
    expect(parseEntry(undefined)).toBeUndefined()
    expect(parseEntry('not json')).toBeUndefined()
    expect(parseEntry('null')).toBeUndefined()
    expect(parseEntry(JSON.stringify({ ...entry, v: 2 }))).toBeUndefined()
    expect(parseEntry(JSON.stringify({ v: 1, body: 'x' }))).toBeUndefined()
  })

  it('gives a new Response each time, with an empty url', async () => {
    const first = entryResponse(entry)
    const second = entryResponse(entry)
    expect(first).not.toBe(second)
    expect(first.url).toBe('')
    expect(first.status).toBe(200)
    expect(first.statusText).toBe('OK')
    expect(await first.json()).toEqual({ a: 1 })
    expect(await second.json()).toEqual({ a: 1 })
  })

  it('has no body for HEAD and for 204', async () => {
    expect(entryResponse(entry, 'HEAD').body).toBeNull()
    expect(entryResponse({ ...entry, status: 204, body: '' }).body).toBeNull()
  })

  it('keeps the headers but those that are wrong for the kept text', () => {
    const headers = new Headers({
      etag: '"1"',
      'content-encoding': 'gzip',
      'content-length': '9',
      'set-cookie': 'a=1',
    })
    expect(entryHeaders(headers)).toEqual([['etag', '"1"']])
    expect(entryHeaders(headers, 'HEAD')).toEqual([
      ['content-length', '9'],
      ['etag', '"1"'],
    ])
  })

  it('is fresh until storedAt + staleTime', () => {
    expect(isFresh(entry, 500, 1499)).toBe(true)
    expect(isFresh(entry, 500, 1500)).toBe(false)
    expect(isFresh(entry, 0, 1000)).toBe(false)
    expect(isFresh(entry, Number.POSITIVE_INFINITY, 1e15)).toBe(true)
  })

  it('lives for the larger of gcTime and staleTime, 24 days at most', () => {
    expect(ttlOf()).toBe(300_000)
    expect(ttlOf(600_000)).toBe(600_000)
    expect(ttlOf(10, 20)).toBe(20)
    expect(ttlOf(Number.POSITIVE_INFINITY)).toBe(MAX_TTL)
    expect(MAX_TTL).toBe(24 * 86_400_000)
    expect(ttlOf(0, 0)).toBe(0)
  })

  it('asks with the validators of the entry, unless the caller asks a condition', () => {
    const kept: Entry = {
      ...entry,
      headers: [
        ['etag', '"7"'],
        ['last-modified', 'Mon, 01 Jan 2024 00:00:00 GMT'],
      ],
    }
    const headers = new Headers()
    expect(addConditions(headers, kept)).toBe(true)
    expect(headers.get('if-none-match')).toBe('"7"')
    expect(headers.get('if-modified-since')).toBe('Mon, 01 Jan 2024 00:00:00 GMT')

    const own = new Headers({ 'if-none-match': '"mine"' })
    expect(addConditions(own, kept)).toBe(false)
    expect(own.get('if-none-match')).toBe('"mine"')
    expect(own.has('if-modified-since')).toBe(false)

    expect(addConditions(new Headers(), entry)).toBe(false)
  })
})

describe('the key', () => {
  const base = { namespace: 'ns', method: 'GET', url: new URL('http://test/a?b=1') }

  it('begins with the namespace', () => {
    expect(keyOf(base).startsWith('ns:')).toBe(true)
    expect(keyOf({ ...base, namespace: 'other' })).not.toBe(keyOf(base))
  })

  it('differs by scope, method, URL, vary values and body hash', async () => {
    const keys = [
      keyOf(base),
      keyOf({ ...base, scope: 'ada' }),
      keyOf({ ...base, scope: 'bob' }),
      keyOf({ ...base, method: 'HEAD' }),
      keyOf({ ...base, url: new URL('http://test/a?b=2') }),
      keyOf({ ...base, url: new URL('http://other/a?b=1') }),
      keyOf({
        ...base,
        varied: await variedOf(['accept-language'], new Headers({ 'accept-language': 'bg' })),
      }),
      keyOf({
        ...base,
        varied: await variedOf(['accept-language'], new Headers({ 'accept-language': 'en' })),
      }),
      keyOf({ ...base, varied: await variedOf(['accept-language'], new Headers()) }),
      keyOf({ ...base, hash: 'abc' }),
    ]
    expect(new Set(keys).size).toBe(keys.length)
  })

  it('does not see headers that are not in vary, or the order and case of vary', async () => {
    const headers = new Headers({ 'accept-language': 'bg', accept: 'text/plain', 'x-other': '1' })
    expect(keyOf({ ...base, varied: await variedOf([], headers) })).toBe(keyOf(base))
    expect(keyOf({ ...base, varied: await variedOf(['Accept', 'accept-language'], headers) })).toBe(
      keyOf({ ...base, varied: await variedOf(['accept-language', 'accept'], headers) }),
    )
  })

  it('has the URL without its fragment and with the query sorted by name', () => {
    expect(keyUrl(new URL('http://test/a?b=1&a=2#top'))).toBe('http://test/a?a=2&b=1')
    expect(keyUrl(new URL('http://test/a?a=2&b=1'))).toBe('http://test/a?a=2&b=1')
  })

  it('keeps the order of repeated names', () => {
    expect(keyUrl(new URL('http://test/a?t=2&a=0&t=1'))).toBe('http://test/a?a=0&t=2&t=1')
    expect(keyUrl(new URL('http://test/a?t=1&a=0&t=2'))).not.toBe(
      keyUrl(new URL('http://test/a?t=2&a=0&t=1')),
    )
  })

  it('takes the key of the caller in place of the built-in one, after the namespace and the scope', () => {
    const custom = keyOf({ ...base, custom: 'mine' })
    expect(custom.startsWith('ns:')).toBe(true)
    expect(keyOf({ ...base, custom: 'mine', url: new URL('http://x/y') })).toBe(custom)
    // A `HEAD` stores no body, so it must not give a `GET` its answer.
    expect(keyOf({ ...base, custom: 'mine', method: 'HEAD' })).not.toBe(custom)
    expect(keyOf({ ...base, custom: 'mine', scope: 'ada' })).not.toBe(custom)
    expect(keyOf({ ...base, custom: 'other' })).not.toBe(custom)
  })

  it('cannot be made the same by parts that hold its separators', () => {
    expect(keyOf({ ...base, scope: 'a","GET' })).not.toBe(keyOf({ ...base, scope: 'a' }))
  })

  it('hashes a body', async () => {
    expect(await hashBody('a')).toMatch(/^[0-9a-f]{64}$/)
    expect(await hashBody('a')).toBe(await hashBody('a'))
    expect(await hashBody('a')).not.toBe(await hashBody('b'))
  })
})

describe('tags', () => {
  it('are the namespace, under: for the origin and each prefix, exact: for the path, tag: for names', () => {
    expect(tagsOf('ns', new URL('http://test/users/7/posts?page=2'), ['reports'])).toEqual([
      'ns',
      'ns:under:http://test',
      'ns:under:http://test/users',
      'ns:under:http://test/users/7',
      'ns:under:http://test/users/7/posts',
      'ns:exact:http://test/users/7/posts',
      'ns:tag:reports',
    ])
  })

  it('are without a trailing slash', () => {
    expect(tagsOf('ns', new URL('http://test/users/'))).toEqual(tagsOf('ns', new URL('http://test/users')))
    expect(tagsOf('ns', new URL('http://test/'))).toEqual([
      'ns',
      'ns:under:http://test',
      'ns:exact:http://test',
    ])
  })

  const resolve = (path: string | URL) => new URL(path, 'http://test')

  it('are dropped by path, exact path, names, or all', () => {
    expect(dropTags('ns', '/users/', resolve)).toEqual(['ns:under:http://test/users'])
    expect(dropTags('ns', '/users?page=2', resolve)).toEqual(['ns:under:http://test/users'])
    expect(dropTags('ns', { exact: '/users' }, resolve)).toEqual(['ns:exact:http://test/users'])
    expect(dropTags('ns', { tags: ['a', 'b'] }, resolve)).toEqual(['ns:tag:a', 'ns:tag:b'])
    expect(dropTags('ns', undefined, resolve)).toEqual(['ns'])
    expect(dropTags('ns', ['/a', { exact: '/b', tags: ['c'] }], resolve)).toEqual([
      'ns:under:http://test/a',
      'ns:exact:http://test/b',
      'ns:tag:c',
    ])
  })

  it('of a write: at and below its path, and its parent path alone', () => {
    expect(writeTags('ns', new URL('http://test/users'))).toEqual([
      'ns:under:http://test/users',
      'ns:exact:http://test',
    ])
    expect(writeTags('ns', new URL('http://test/users/7?x=1'))).toEqual([
      'ns:under:http://test/users/7',
      'ns:exact:http://test/users',
    ])
    expect(writeTags('ns', new URL('http://test/'))).toEqual(['ns:under:http://test'])
  })
})
