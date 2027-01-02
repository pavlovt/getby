# getby: plan

getby was called torioki until 0.32.0. This plan keeps the names of the time it was written: read `torioki/x` as
`getby.js/x`, and `ToriokiError` and the like as `GetbyError`.

torioki is an HTTP client built on `fetch`, for the browser and the server, with a cache inside it.
"Torioki" (取り置き) is Japanese for something taken off the shelf and held for you.

This file is the architecture and the steps of version 0.1.0. Each step names the model that does it. The
project was called zapas until 0.2.0, which changed only the name. What comes after 0.2 is at the end:
[every framework, and the server](#after-02-every-framework-and-the-server). What 1.0 needs is the last
section: [To 1.0](#to-10).

## Settled with the user

- Calls return the parsed body, as ofetch does. Nobody calls `.json()`.
- The cache is comparable to TanStack Query's, with far less to write: no query keys, no query
  functions, no provider. It can be switched off, for a client, for a call, and while the app runs.
- The API borrows from ofetch and axios.
- The first reactive adapter is for Svelte 5.
- torioki works with Hino (`D:\work\hino`) on the front end and the back end, and with re-runes
  (`D:\work\small\re-runes`).
- `resource` of re-runes stays as the small built-in. Later re-runes points to torioki where it now points to
  TanStack Query.
- The glue lives in torioki, as subpaths with optional peer dependencies.
- 0.1.0 is: the client, the cache with a memory store, the Svelte adapter, and Hino's stores working as
  torioki stores.
- The repository is public on GitHub, `pavlovt/torioki`, from the first commit. npm at 0.1.0.

## Also settled

Proposed while writing this plan, and confirmed by the user on 2026-12-28.

1. **No retries by default.** ofetch retries once. `retry: 2` on the client turns them on.
2. **`api.post(url, body, options)`**, as in axios, and not `api.post(url, { body })`.
3. **The cache is on by default with `staleTime: 0`.** A plain call still goes to the network every
   time. What it gives at once: identical calls that run together share one request, `ETag` answers are
   revalidated, and reactive queries of one URL share their answer.
4. **No `torioki/hino` adapter.** The store type of torioki has the shape of Hino's `CacheStore`, so
   `memoryStore`, `redisStore` and the Durable Objects store of Hino are torioki stores as they are. This
   replaces the "Hino store adapter" that was agreed.
5. **`gcTime` counts from when an answer was stored**, not from when it was last used as in TanStack
   Query. A store such as Redis only knows a lifetime from the write.
6. **No axios `interceptors` alias in 0.1.** An axios interceptor gets a config object and torioki hooks get
   a `Request`, so an alias would look the same and behave differently.
7. **Only text bodies are cached in 0.1** (JSON, text, XML). Binary answers pass through.

## The three layers

```
query(api, source)          reactive: current, loading, error      torioki/svelte
api(url, options)           parsed body, errors, shortcuts         torioki
api.fetch(input, init)      a caching fetch: Request in, Response out
```

Each layer only calls the one below. The cache is in the lowest layer, so everything above it, and
any library that takes a `fetch` (Hino's typed client), gets it.

## Public API

```ts
import { createClient } from 'torioki'

const api = createClient({
  baseURL: 'https://api.example.com',
  headers: async () => ({ authorization: `Bearer ${await token()}` }), // or a plain object
  timeout: 10_000,
  retry: 2,
  cache: { staleTime: 60_000 },
})

const users = await api<User[]>('/users', { query: { page: 1 } }) // parsed
const made = await api.post<User>('/users', { name: 'Ada' })        // drops what is kept of /users
const full = await api.raw<User[]>('/users')                        // { data, status, headers, cached, stale, ... }
const response = await api.fetch('/users')                          // a Response, as fetch gives

await api.invalidate('/users')                // /users and everything below it
await api.invalidate({ tags: ['reports'] })
await api.invalidate()                        // everything this client stored
const kept = await api.peek<User[]>('/users') // { data, stale, storedAt } or undefined; never a request
await api.set('/users/7', user)               // write an answer by hand
const off = api.subscribe((event) => {})      // 'set' and 'invalidate' events
api.cache.enabled = false                     // off while the app runs

const forRequest = api.create({ fetch: event.fetch }) // same store and events, other defaults
```

Shortcuts: `get`, `head`, `delete` take `(url, options)`; `post`, `put`, `patch` take `(url, body, options)`.

### Options

Of the client and of a call (the call wins; headers and hooks are merged, and so are `vary` and `tags`):

| Option | Default | Meaning |
|---|---|---|
| `baseURL` | none | Relative URLs are resolved against it. In a browser, the page's origin otherwise. |
| `headers` | none | An object, a `Headers`, or a function that gives one (may be async). The client's function runs for every call. |
| `query` | none | An object added to the URL. `undefined` and `null` values are left out, an array repeats the name. |
| `body` | none | A plain object or array is sent as JSON with `content-type: application/json`. Anything `fetch` takes passes through. |
| `fetch` | the global one | The function that makes the request. SvelteKit: `event.fetch`. Tests: `app.request`. |
| `timeout` | none | Milliseconds for one attempt. |
| `retry` | `0` | A number, or `{ attempts, delay, statuses, methods }`. |
| `responseType` | by content type | `'json'`, `'text'`, `'blob'`, `'arrayBuffer'`, `'stream'`. |
| `parseJson` | `JSON.parse` | For dates or big numbers. |
| `cache` | on, see below | `false`, `true`, cache options, or one of fetch's own strings. |
| `invalidates` | `'auto'`; `false` for a `POST` that asks for the cache | What a write drops: `'auto'`, `false`, or a list of what `api.invalidate` takes. |
| `onRequest`, `onResponse`, `onError` | none | Hooks. A function or a list. |
| every other `RequestInit` field | | Passed to `fetch`: `method`, `signal`, `credentials`, `mode`, ... |

Cache options:

| Option | Default | Meaning |
|---|---|---|
| `store` | `memoryStore()` | Where answers are kept. Client only. |
| `staleTime` | `0` | For how long an answer is given without a request, in milliseconds. |
| `gcTime` | `300_000` | For how long an answer is kept after it was stored. The store's lifetime is the larger of this and `staleTime`, at most 24 days. |
| `staleWhileRevalidate` | `false` | Give a stale answer at once and fetch behind it. |
| `staleIfError` | `false` | Give a stale answer when the request fails, or the server is down (500, 502, 503, 504). |
| `tags` | none | Names for `api.invalidate({ tags })`. Joined with the client's. |
| `vary` | none | Header names whose values are part of the key, such as `accept-language`. Not for credentials. Joined with the client's. |
| `scope` | none | A string, or a function that gives one: whose data this is (a user id, a tenant). Part of the key. |
| `shared` | `true` outside a browser | The store may be read for more than one user. Client only. |
| `namespace` | `'torioki'` | Begins every key and tag. Two clients on one store need two. Client only. |
| `maxBodySize` | `2_000_000` | Larger answers are not kept. Characters of text. Client only. |
| `key` | none | A function `(request) => string` in place of the built-in key. |

`cache` as one of fetch's strings: `'no-store'` skips the cache stage, `'reload'` does not read but
stores, `'force-cache'` gives what is kept whatever its age. The string also goes to `fetch`.

## The caching fetch, step by step

`api.fetch(input, init)`. `input` is a string, a `URL` or a `Request`, as for `fetch`.

1. **Build.** Merge the defaults with `init`, resolve the URL, add `query`, merge the headers, make a
   `Request`. Run `onRequest`; a hook may return another `Request`.
2. **Is the cache stage on?** Not when the client has `cache: false`, `api.cache.enabled` is false, or the
   call has `cache: false` or `'no-store'`. Then: network (step 6), then step 8.
3. **Can this request be cached?**
   - `GET` and `HEAD`: yes. A `POST`: only when the call itself has `cache: true` or cache options,
     and its body is a string, a `URLSearchParams` or was made JSON by torioki. A hash of the body is then
     part of the key. Any other method: never, since 0.30.0.
   - **The safety rule.** With `shared` true, a request that has an `authorization`, `cookie` or
     `proxy-authorization` header is not cached unless a `scope` or a `key` is given. One user's
     answer must never reach another. In a browser `shared` is false: the memory is one visitor's.
   - Not cacheable: network (step 6), then step 8.
4. **Key.** `namespace`, `scope`, the method, the URL without its fragment and with the query sorted by
   name (stable, so repeated names keep their order), the values of the `vary` headers, the body hash.
5. **Read.** `store.get(key)`. A store that throws counts as a miss.
   - An answer stored without one of the call's `tags` counts as stale, also for `'force-cache'`: a
     drop of that name would leave it. It is asked for again and stored with the name.
   - Fresh (`now < storedAt + staleTime`, and not `'reload'`): answer from the cache. Done.
   - `'force-cache'` and there is an answer: give it. Done.
   - Stale with `staleWhileRevalidate`: give it now, and run step 6 behind it; a failure there is only
     reported to `onError`.
   - Otherwise go on, and remember the stale answer as `previous`.
6. **One request per key.** A map of key to the running request. A caller that finds one waits for it and
   gets its own `Response` made from the same stored answer. Two callers do not share it: one with
   `'reload'` when the request ran before the call (it may give what was there before), and one whose
   `tags` the request does not store with. They wait for its end and then ask themselves. Otherwise the
   caller starts one:
   1. `fill = await store.claim(key, ttl, tags)`, before the request. A `set`, `delete` or dropped tag
      while the request runs makes the claim worthless, so an answer that was old before it was stored
      is not kept.
   2. With `previous`: send `If-None-Match` for its `ETag` and `If-Modified-Since` for its
      `Last-Modified`, unless the caller set them.
   3. Network, with the timeout and the retries.
   4. `304` with `previous`: the answer is `previous` with a new `storedAt`. It is written again when
      `staleTime` is above 0, or when more than half of its lifetime is over. Otherwise `fill()` with no
      value. A `304` whose headers would not let an answer be stored: see after the audit.
   5. An answer that may be stored (below): read the text, `fill(json)`, send a `set` event, answer from
      the entry.
   6. An answer that may not be stored: `fill()`, and the caller who started gets the live `Response`.
      Callers who waited make their own request. What was kept for the key is deleted
      (`store.delete`): it is older than this answer, and would be given as fresh after it. The same
      for an answer that is too large or has no claim. Not for a failure, and not for a `304` to a
      condition of the caller's own.
   7. A failure with `previous` and `staleIfError`: give `previous`, marked stale. Otherwise reject, for
      the callers who waited too.
   8. Always take the request out of the map.
7. **Network.** For each attempt: the caller's signal and a timeout signal together (`AbortSignal.any`),
   then `fetch`. Try again after a network error or a status of 408, 425, 429, 500, 502, 503 or 504, when
   the method is `GET`, `HEAD`, `PUT`, `DELETE` or `OPTIONS` (or is in `retry.methods`), the body can be
   sent again, and the caller did not abort. Wait `min(1000 * 2 ** attempt, 30_000)` ms between attempts
   by default.
8. **A write drops what it made old.** After a 2xx answer to a request that is not `GET` or `HEAD` and was
   not cached itself (nor is a `POST` whose call asked for the cache, see after the audit), also with the cache stage off (`'no-store'`, `cache: false`,
   `api.cache.enabled = false`): what is kept is as old after the write. `'auto'` drops every answer at or below the URL's path, and
   the answers of its parent path alone (any query). `POST /users` drops `/users` and below;
   `PATCH /users/7` drops `/users/7` and below, and the lists at `/users`. The drop is awaited before the
   answer is given. If the store fails here the answer is still given, and the failure goes to `onError`.
9. **`onResponse`**, for every answer, with `cached` and `stale`. Then return.

`api.fetch` behaves as `fetch` does: a status of 400 or above is a `Response`, not an error. A network
failure rejects with what `fetch` threw, a timeout with a `TimeoutError`, an abort with the caller's
reason. `cacheInfo(response)` gives `{ cached, stale, storedAt }` for a `Response` of `api.fetch`.
A `Response` made from the cache has an empty `url`: the platform does not let it be set.

### What may be stored

All of these hold:

- the status is 200 to 299, and not 206;
- the content type is `application/json`, ends in `+json`, is `text/*` except `text/event-stream`, is
  `application/xml` or ends in `+xml`; or there is no body (204, `HEAD`). `application/x-ndjson` and
  `application/jsonl` are streams and are never stored;
- `content-length`, when there is one, and the text that was read are within `maxBodySize`;
- the answer has no `Cache-Control: no-store`;
- with `shared` true: no `Set-Cookie`, and no `Cache-Control: private`.

An entry is JSON text: `{ v: 1, url, status, statusText, headers: [name, value][], body, storedAt, tags?, byHand?, vary? }`.
`vary` is `[name, value | null][]`: the headers that the `Vary` of the answer named, with what the
request had of each (see "Choices made after the audit of 0.28.0").
`tags` are the names it was stored with, left out when there are none. An answer keeps its names when
a call without them stores it again or `api.set` writes it, so a name is lost only with the entry.
Freshness is worked out by the reader, with the reader's `staleTime`.

### Tags and dropping

Every entry has these tags, each beginning with the namespace:

- the namespace itself;
- `under:` for the origin and for each prefix of the path, the whole path included;
- `exact:` for the whole path;
- `tag:` for each name in `tags`.

Paths are without a trailing slash, and each part is decoded and encoded again, so that `%40` of `params` and
a typed `@` are one name (since 0.34.1). The key keeps the URL as it is: two spellings are two entries.
`api.invalidate('/users')` drops `under:<origin>/users`;
`{ exact: '/users' }` drops that path with any query; `{ tags }` drops the names; no argument drops the
namespace. A pattern is a path, not a glob: Hino's stores drop by tag without searching keys, and a tag
costs the same for one entry as for a million.

`api.invalidate` rejects when the store fails: the old answer may still be there. It sends an
`invalidate` event with the tags, also when the store fails (until 0.34.0 it did not): what is shown and
what the client remembers is as old then, such as that of a visitor who has signed out. `api.set` writes with `store.set`, which in Hino means "this value
changed", and sends a `set` event. Events stay in the process, among a client and those made with
`create()`.

### Choices made in step 4

Where the text above was silent. Each takes the side that cannot give a wrong or another user's answer.

- With `shared` true, a `fetch` given by `create()` or by a call (not the first client's) is cached only
  with a `scope` or a `key`: SvelteKit's `event.fetch` adds the visitor's cookies where torioki cannot see them.
  The first client's `fetch` is trusted only when the store is the client's own (no `store` given). With
  a `store` and a `fetch` both given, nothing is cached without a `scope` or a `key`: the client may be
  one made for each request, and the store is then read for the next visitor. Which it is cannot be
  seen, also not from the clients made before (a store may outlive the process).
- `shared` can be made true by `create()` or a call, never false. `store`, `namespace` and `maxBodySize`
  are those of the first client; elsewhere they are ignored.
- A client with `cache: false` stays off for a call with `cache: true`. `create({ cache })` can turn it on.
- `cache.enabled` is one switch for a client and those made with `create()`.
- Where there is no SHA-256 (a page not served securely), the key of a method other than `GET` and
  `HEAD` has the body itself, up to 2,000 characters, and only in the memory of a page: it may hold a
  password, so with a store that was given, on a server and for a shared client the call is not cached.
  A `key` of the app stands in place of the body and needs no hash. Such a method is not
  cached when an `onRequest` hook returned another `Request`: its body is then not known. The content
  type is in the key with the body.
- A `key` function gives the part after the namespace and the scope; both still begin the key.
- A scope that is empty, or a function that gives nothing, is no scope.
- `'no-cache'` always asks, with the validators of what is kept. `'only-if-cached'` reads as
  `'force-cache'`. The `cache` of a `Request` given as input counts as the call's string.
- A caller's own condition (`If-None-Match`, `If-Match`, `If-Range`, ...) makes the `304` theirs.
- Text in a charset other than UTF-8 is not stored: it is kept as it was read. `set-cookie`,
  `content-encoding` and (but for `HEAD`) `content-length` are not kept with an entry.
- A text above `maxBodySize` was read already, so it is given from memory and not stored.
- A lifetime of 0 (`gcTime` and `staleTime` both 0) stores nothing; the request is still shared.
- A `set` or a drop in this process takes the running requests it concerns out of the map: who calls
  after it gets a new request, and the old request sends no `set` event.
- When the caller who started a request aborts, those who waited make it themselves. A caller who
  waits and aborts gets its own reason. An abort is never answered with `staleIfError`.
- `staleIfError` is each caller's own, and is for a request that fails, not for a status of 500.
  (Since 0.35.0 it is for a 500, 502, 503 and 504 too: see "Choices made after the audit of 0.34.1".)
- A request behind a stale answer does not have the caller's signal.
- `peek`, `set`, `keyOf` and `where` run `onRequest`, as a call does (since step 36: before it they ran
  none, and a hook that changed the URL or a `vary` header made them miss). They do not run `onError`,
  but `peek` does when its `onResponse` hook throws (since the audit). `peek` runs `onResponse` (see
  after the review), but not on an answer written by hand (step 36).
- `set` gives false and writes nothing for a call that is not one that is cached.
- The query of the client and of the call are merged by name. A path is joined to `baseURL`:
  `/users` on `https://host/api` is `https://host/api/users`. Outside a browser a relative URL needs a
  `baseURL`, also with SvelteKit's `event.fetch` (`baseURL: event.url.origin`).
- A `set` event has `key`, `tags`, `url` and `entry`; `keyOf(input, init)` gives the key and tags of a
  call, which is how the reactive layer knows an event is about what it shows.
- `cacheInfo` also gives `url` and `request`, for `raw` and for `ToriokiError`.
- The lowest layer is `createFetcher` in `src/fetch.ts`. It merges the options and makes a plain object
  JSON; `set` takes `{ body, status, headers }` and `peek` gives the entry and a `Response`.

### Choices made after the review

- `onResponse` runs for every answer that is given: also for `peek` and for the entry of a `set` event
  (`api.read`, `fetcher.answer`), with `cached: true`. A hook that returns another `Response` then gives
  the same data to a call and to a query. `api.set` wrote what the server would answer, before the
  hooks. Since step 36 it writes what a caller sees, and no `onResponse` hook runs on what was written
  by hand: see "Choices made in step 36".
- A store that fails is reported to `onError` once for a request.
- `api.where` gives the `scope` of a cached call.
- A query is a read whatever its method: its request drops nothing.
- A `cache` string in the source of a query keeps the cache options of the query.
- The query of a URL is sorted as it is written, not decoded. A custom `key` is joined with the method.

### Choices made after the audit

The audit of 0.11.0 and what was done about it: `AUDIT-PLAN.md`.

- `//host/x` is a path, with or without a `baseURL`: a path from a visitor cannot lead to another host.
  Credential headers are not taken off a call to another origin: no list of names is complete.
- A `POST` whose call asks for the cache is a read also when it cannot be kept. It drops only what
  `invalidates` names. `mode: 'no-store'` asks for no cache, and such a `POST` drops as before.
- The safety rule also sees `x-auth-token`, `x-access-token` and `x-session-token`. There is no option
  to add names: `scope` is that option.
- The `onError` hooks hear of an `onResponse` hook that throws, with the error as it was thrown (no
  `mapError`), and of a failure that `staleIfError` answered.
- An entry whose `WeakRef`s are both gone counts as another: the memory forgets the answer.
- `onRetry` is a field of the `retry` options, not a hook of the client: it runs before each wait, only
  looks, and is awaited. `onRequest` and `onError` keep their one meaning each.
- The default wait before a retry is between half and the whole of `min(1000 * 2 ** attempt, 30_000)`,
  by chance. A `delay` of the caller and what `Retry-After` asks are exact.
- A `refetchInterval` above 2 147 483 647 is none, as is one whose function throws. A render that
  gives another time than the one waited for counts it from when that wait began.
- `known()` gives nothing for a call with `cache: false` or `'no-store'`.
- An entry of a store with a status outside 200 to 599, no `statusText` or a header that is not a pair
  of text counts as a miss.
- A `304` with `Cache-Control: no-store`, or with `private` or `Set-Cookie` with `shared` true, gives
  `previous` to the caller who started the request, ends the claim with no value and deletes the key.
  Callers who waited make their own request, without that entry, as after an answer that may not be stored: each one who
  gets the answer had it confirmed. The answer has an `entry` and no `place`, so no client remembers it.
  Behind a stale answer (`staleWhileRevalidate`) the entry is only removed. No event is sent, as for a
  `200` that is not stored. The other headers of a `304` are not written into the entry (step 27).
- A `304` with a `staleTime` of 0 writes the entry again when it is older than half of the caller's
  lifetime (the larger of `gcTime` and `staleTime`), with the new `storedAt` and the names it had. Not on
  every `304`: that is a write to Redis for each. The lifetime is the caller's, as for every write: what
  the one who stored it asked for is not kept with the entry.
- **The time limit ends with the body.** The timer of an attempt is cleared when the body has been read
  to its end (by the fetch that stores it, or by the client that parses it), when it is let go unread (a
  retry, a `304`, a `401` that is sent again, a request behind a stale answer), and with the headers of a `HEAD`, of an answer without a body and of a stream. A copy of a
  `401` is under the limit of the first: reading one copy to its end ends it, since every copy then has
  the whole body; letting one go ends it only when it is the last. An `onResponse` that gives another
  `Response` passes the limit on to it. A `Response` that `api.fetch` gives keeps its timer to the end,
  as before: nothing says when the caller has read it. `timeout` is above 0 and at most 2 147 483 647,
  or the call throws a `TypeError`, as it is and not through `mapError`.
- **No copy of a `401` is left unread.** The copy for `onUnauthorized` is made when the hook runs, not
  for a call that waits for the sign-in of another, and is let go when the hook ends: a hook reads it
  before it returns. A request that others wait for counts them, and makes the spare copy only when
  there are any. Each takes a copy of the spare, and the last one the spare itself; one who left
  while waiting has theirs let go. The first `401` is also let go when the caller leaves during the
  sign-in.
- **A hook's source is taken as made at each render at the third new object in a row**, not at the
  second: two renders in a row that differ only in an object that is not plain may be a file that was
  picked again while the first was sent. Step 36 kept the count, beside its rule for a source that never
  stays: see "Choices made in step 36".
- `vary` and `tags` are joined, not replaced: the lists of the client, of `create()` and of the call are
  one list without repeats, and so are those of a query's options and of the `cache` of its source. A
  longer `vary` can only miss; a shorter one gave the answer of another language. No layer can take a
  name out. `api.known` names a call by the `vary` it is given, as before: the client's list is the
  same for all the calls of one memory.

### Choices made after the audit of 0.28.0

- **A `scope` that is a function is asked again where an answer is remembered by the name of its call**:
  `api.known`, the failure of a call, and what a query remembers itself. The name has no function in it,
  so the answer of the visitor before was shown at a first read. A scope with no argument is called at
  once and compared with the scope the answer was stored under. One that takes the request, gives a
  promise or throws cannot be asked at once, and then nothing is known. Not for a page that a server
  renders with the client that fetched: that client is one visitor's.
- `Vary: *` is not kept, and on a `304` it removes what is kept, as `no-store` does. The names of a
  `Vary` were not read then; they are since 0.30.0, see below.
- `staleIfError` gives what the store has when a drop or a `set` came while the request ran: nothing
  after a drop, and the value that was written by hand after a `set`.
- A `key` that gives `undefined`, `null` or `''` is no key: the call is not cached. As text it was one
  key for every such call.
- `'only-if-cached'` never asks. With nothing kept, or for a call that is not cached, the answer is a
  `504` that no server sent. The string is not given to the `Request`, which takes it only with
  `mode: 'same-origin'`.
- A store that throws on a read is told to `onError`, once for a request with what the claim throws.
- A `retry` that is no number of retries is a `TypeError` before anything runs, as a wrong `timeout` is.
- In `query`, a date is its ISO text and a plain object is JSON, as in a form. `String(date)` has the
  time zone of the machine in it, so a server and a browser named one call differently.
- A body that is an instance of a class with no `toJSON()`, and that `fetch` does not know, is refused.

Settled with the user on 2026-12-30, after that release, and built as 0.30.0:

- **Only a `POST` can be a read by what its call says.** A `PUT`, `PATCH` or `DELETE` with `cache: true`
  or cache options was answered from the cache, so it was not sent, and it dropped nothing. Any other
  method than `GET`, `HEAD` and `POST` is a write whatever its call says. This is step 3 of "The caching
  fetch, step by step", where "another method" is now `POST` alone.
- **The names of a `Vary` are compared.** An entry keeps, for each header that the `Vary` of its answer
  names, what the request had: `vary` in the entry. A request with another value is a miss, in every
  place that gives an entry: the read, `peek`, a caller that joined the request of another,
  `staleIfError`, `staleWhileRevalidate`, `force-cache` and `only-if-cached`. It is not asked about with
  the `ETag` of the other value either. One key has one entry, so the last value wins; `vary` of the
  options is what keeps an answer for each. What `set` writes takes over the names of the entry that it
  replaces, with the values of its own request (until 0.34.0 it had none, and was given for every value).
  Where nothing is kept no names are known, and it is given for every value.
  - Not compared: `accept-encoding` (what is kept is decoded), the names of the `vary` option (in the
    key), and anything with a `key` function, which stands in place of the headers. That is also the
    way out for an app that does not want it.
  - A credential header is compared by a hash (`hashBody`), never written as text: an entry is in a
    store that others may read. No SHA-256, no entry. A header that the browser adds unseen, as the
    cookie, is `null` both times: `Vary: Cookie` changes nothing in a browser, and `scope` is what
    says whose an answer is.
  - The memory of the client (`api.known`, the first read of a query) is not compared: it has no
    request to compare with, and leaving out every answer with a `Vary` would take the first paint
    from most APIs, which send `Vary: Origin`. The load that follows asks, and corrects it.
  - `dehydrate()` carries parsed data and no entry, so a page that a server rendered is not touched.
- **A server with a `window` and a `document` is warned about, once**, and still taken for a browser:
  `serverWithPage()` in `src/cache.ts`. Node, both globals, not Electron, not a test (`NODE_ENV` of
  `test`, `VITEST`, `JEST_WORKER_ID`), and `shared` not said. Treating it as shared was not chosen: the
  guess could be wrong, and a warning breaks nothing.

### Choices made after the audit of 0.34.1

The audit: `docs/audits/2027-01-02.md`, and its plan beside it. Decided by the user on 2027-01-02.

- **A `POST` that reads drops the `invalidates` of its own call**, when the server answered it, kept or
  not. An answer from the cache drops nothing: nothing was done on the server. The list of a client or
  of `create()` is for writes: a search would drop it each time it asks, and its own answer with it.
- **A credential is in a key as its hash.** The value of a `vary` header of the `CREDENTIALS` list is
  hashed as it is in the `vary` of an entry. Where nothing can be hashed such a call is not kept. Any
  other header is in the key as it is: the list cannot be complete, so a secret belongs in `scope`.
- **`staleIfError` is for a server that is down too**: a 500, 502, 503 or 504, as RFC 5861 has it. The
  kept answer is given, marked stale, the `onError` hooks get a `GetbyError` of the status, and the
  entry stays, also after a `reload`. Any other status is an answer, and is given. A request that is
  started without `staleIfError` still removes what is kept on such a status. Who waited for the
  request of another reads the store again before it is given anything: it hears of no drop that
  came after that request, and a dropped answer is never given back.
- **A `POST` that reads drops nothing inside the fetcher of a `resource`**, whatever its call names: it
  would drop what the fetcher has just read. Nor does the request that `staleWhileRevalidate` sends
  behind an answer from the cache.
- **`onRefused` of `followChanges`**: each refusal by a status, and `false` ends the feed for that
  follower. Without it nothing changed.
- **The peer range of `@re-runes/*` is `>=0.22.0`**, the version that is tested. The lowest version of
  every other peer range is tested in CI (`scripts/floors.mjs`).

## The store

The same shape as `CacheStore` in `D:\work\hino\src\cache\store.ts`. Values are JSON text.

```ts
export type StoreFill = (value?: string) => void | PromiseLike<void>

export interface Store {
  get(key: string): string | undefined | PromiseLike<string | undefined>
  set(key: string, value: string, ttl: number, tags: readonly string[]): void | PromiseLike<void>
  delete(key: string): void | PromiseLike<void>
  deleteTags(tags: readonly string[]): void | PromiseLike<void>
  claim(key: string, ttl: number, tags: readonly string[]): StoreFill | PromiseLike<StoreFill>
}
```

`memoryStore({ max = 1000 })` of torioki follows Hino's: a `Map` in the order of use, entries with an end,
a set of claims that `set`, `delete` and `deleteTags` empty. torioki fills with `claim` and writes with `set`
only in `api.set`, which is how Hino wants a cache filled.

## The parsed client

- **Answer.** By `responseType`, or by content type: JSON types give the parsed value (an empty body
  gives `undefined`), `text/*` and XML give a string, anything else a `Blob`. `text/event-stream`, `application/x-ndjson` and
  `application/jsonl` give the stream, because they may have no end. An answer with no content type and an
  empty body gives `undefined`. 204, 205 and `HEAD` give
  `undefined`.
- **Errors.** A status outside 200 to 299, a network failure, a timeout or a body that cannot be parsed
  throws a `ToriokiError` with `kind` (`'http'`, `'network'`, `'timeout'`, `'parse'`), `status`,
  `statusText`, `data` (the parsed error body), `response`, `request` and `cause`. Its message is the
  method, the URL and the status. An abort by the caller is thrown as it is.
- **`api.raw`** gives `{ data, status, statusText, headers, url, ok, cached, stale, response }`.
- **`api.peek`** reads the store and parses. It never makes a request.
- **Hooks.** `onRequest({ request, options })` may return a `Request`.
  `onResponse({ request, response, cached, stale, options })` may return a `Response`.
  `onError({ request, error })` only looks. The client's hooks run before the call's.

## The reactive layer

```ts
import { query } from 'torioki/svelte'

const todos = query(api, () => ({ url: '/todos', query: { status: filter.status } }), { keepPrevious: true })
const user = query(api, () => (id ? `/users/${id}` : null)) // null, undefined, false: do not fetch

todos.current   // the data, or `initial`
todos.loading   // a request runs or is about to
todos.error     // what the last request threw; the data stays
await todos.refetch()
await todos.invalidate()  // drops this path with any query, so every page and filter of the list
await todos.set(value)    // writes the cache: every query of this URL shows it
```

The names are those of `resource` in re-runes. Options: `initial`, `keepPrevious`, `refetchOnFocus`,
`max` (50 kept answers), and the cache options of a call.

`src/reactive.ts` exports `createQuery(createSubscriber)`. It uses nothing of a framework but that one
function, which has the same shape in `svelte/reactivity` (Svelte 5.7 and later) and in
`@re-runes/*/reactivity`. `src/svelte.ts` is `export const query = createQuery(createSubscriber)`.

How it works:

- **Lazy.** Nothing is fetched until something reads it where reads are followed (a template, a
  `$derived`, an `$effect`). A read elsewhere gives what is known and starts nothing.
- **A getter** calls `subscribe()`, then runs the source, so the reader follows the state that the source
  reads. It works out the key. When the key is another one: abort the running request, show the answer
  kept for the new key (or `initial`, or the previous data with `keepPrevious`), and start loading in a
  microtask. `keepPrevious` holds only while the URL, the query or the body is what changed: with
  another `scope`, header or option the data may be another user's, and `initial` is shown. A scope
  that a function gives is known when the load asks where the call is kept: the data goes then, before
  the request. A getter never calls `update()` itself: Svelte refuses a state change inside a `$derived`.
- **Loading a key.** First `api.peek`: an answer that is kept is shown at once, even a stale one. Then,
  when there was none or it is stale, `api(...)` with the query's signal. `loading` is true until it ends.
  Only the answer of the newest request is taken.
- **Events.** While it has readers it listens to `api.subscribe`: a `set` for its key gives the new data,
  an `invalidate` that names one of its tags fetches again with the old data still shown.
- **`refetch()`** always makes a request (`cache: 'reload'`) that begins after the call: it does not
  share one that was running. Its promise never rejects.
- **The last reader goes.** The running request is aborted, the answers stay, the listener stops. The
  next reader checks again.
- **`refetchOnFocus`.** While read: when the tab is shown again or the network returns, fetch if stale.
  **`refetchOnReconnect`** does only the second.
- **On the server** nothing starts, and `current` is `initial`. Helpers for server rendering are later.

Tests: the logic of `reactive.ts` with a small `createSubscriber` written for the test, and the Svelte
entry in a `*.svelte.test.ts` file with `$effect.root` and `flushSync`, with
`@sveltejs/vite-plugin-svelte` in the vitest config and `resolve.conditions: ['browser']`, so that
Svelte's client runtime runs.

### Choices made in step 6

Where the text above was silent. Each takes the side that cannot show a wrong or another user's data.

- The cache options of a query are beside its other options (`{ staleTime, tags, scope, keepPrevious }`),
  under the `cache` of the source, which wins. A source is a URL or `{ url, ...options of a call }`.
- **Which source it is** is worked out where it is read, from its value: equal values are one source,
  whatever the order of the fields. Functions in it do not count (a source makes new ones each time);
  an object that is not plain, such as a `Blob`, counts as itself. The key of the cache is asked at each
  load. When the same source is kept under another key (a `scope` or a `vary` header changed, the
  cache was switched), what is shown is dropped before anything else. A scope given as a function is
  not followed: the source has to read the state that says whose data it is.
- A source that is off shows `initial`, also with `keepPrevious`: it may be a user who left.
  A change of source clears `error`.
- **A call that is not cached** (`cache: false`, the safety rule, `api.cache.enabled = false`) is a
  query like any other: it loads, `refetch` and `invalidate` work, and a write of the client fetches it
  again, because its tags are known. Nothing says whose its answers are, so the query keeps them only
  while it is read: they go with the last reader. `set` then shows the value in that query alone.
- While nobody reads, events are not heard. A drop that was missed (`api.drops()` is not what it was)
  makes the query forget every answer it remembers; the one that is shown stays until the check.
  A write drops also with `api.cache.enabled = false`, so it fetches the queries again.
- A `set` event while the query's own request runs: an entry that is not the one its answer was made
  from was written after the request began, and it is shown, not the answer.
- `refetch()` works with nobody reading. `invalidate()` ends when the query's own load has ended, if it
  is read. `set(value)` shows the value itself, not a copy of it. `error` is typed `unknown`.
- `loading` is true from the read that finds another source, not from the microtask after it.
- A source that throws, throws where it is read. A URL that cannot be resolved is in `error`.
- **A source has to give the same value while the state it reads is the same.** One that makes a new
  object that is not plain at each run (`signal: AbortSignal.timeout(5000)`, a `Blob`) would be another
  source at every read, and ask without end. When a source has an object that was not seen before, it
  is run a second time; if that gives yet another object, the query is off, with a `TypeError` in
  `error`, and asks for nothing. Not caught: a value that differs by time or chance, such as
  `query: { t: Date.now() }`. That is a documented limit.
- A `$derived` that reads a query is a reader for Svelte also when nothing reads the `$derived` in an
  effect: that is how `createSubscriber` of Svelte counts, and the query then loads.
- For the layer above, the lower ones got: `api.where(url, options)` (`{ url, tags, key? }`, the tags
  also of a call that is not cached), `api.drops()`, `api.read(entry, options)` (the parsed body of the
  entry of a `set` event), `mode` in the cache options (one of fetch's strings together with other
  options; `refetch` is `mode: 'reload'`), and `entry` in `cacheInfo`.
- Vitest transforms for Node as for a server, where the Svelte compiler leaves `$effect` out, and
  the plugin does not let `generate` be set. `test/support/environment.ts` is Node with the files
  transformed as for a browser (`viteEnvironment: 'client'`); it is the environment of all tests.

## With Hino

- **Front end.** `createClient<Api>(manifest, { fetch: api.fetch })`. Hino's client calls
  `fetch(input, init)` and keeps its own `ClientError`; `api.fetch` gives it the cache, shared requests,
  the timeout and the retries of the torioki client's defaults. Streams and sockets are not touched.
- **SvelteKit.** In `load`, `api.create({ fetch: event.fetch })`. For a cache on the server, make the
  client in the request: `createClient({ fetch: event.fetch, cache: { shared: false } })`, without a
  `store`: its memory ends with the request. With a `store` that the requests have in common, give
  `scope` the visitor's id, and never `shared: false`, which says the store is one visitor's.
- **Back end.** A service that calls another API makes a client with `cache: { store }`, where `store`
  is any `CacheStore` of Hino: `redisStore(redis, { prefix: 'torioki:' })`, a Durable Objects store, or
  none for memory. A key that is the same for every user, such as a service's API key, needs
  `scope: 'service'`, because of the safety rule. So does a `fetch` of its own together with a `store`
  (a service binding, `app.request` in a test).
- **Later, in Hino:** a way to get the URL of a typed call without sending it, for reactive queries over
  the typed client; a plugin that gives a client by injection.

## With re-runes

- **Now:** torioki is the fetcher inside `resource`.
- **After 0.1:** `torioki/re-runes/react`, `torioki/re-runes/vue` and `torioki/re-runes/angular`, each
  `createQuery(createSubscriber)` with the function of `@re-runes/<framework>/reactivity`. The names
  `torioki/react`, `torioki/vue` and `torioki/angular` are for the frameworks by themselves (see the end).
- **To check first:** the getter runs the source while a component renders. `resource` of re-runes follows
  its source in an effect of its own (`packages/core/src/resource.ts`). If re-runes does not follow state
  that is read in a getter during a render, `createQuery` gets a second function to be given, an effect.

## Not in 0.1

Record and replay (Memento's idea). Stores for the browser that survive a reload. Checking answers
with Standard Schema. A mode that follows the server's `Cache-Control`. `Retry-After`. Infinite and
paged queries, optimistic updates, devtools, server rendering helpers. Events between tabs. Caching
binary answers. Keeping `current` the same object when a refetch gives the same text.

## The project

Copy Hino's setup (`D:\work\hino`): pnpm, `"type": "module"`, TypeScript with the same strict options,
Biome with the same style (single quotes, no semicolons, 110 columns), vitest, Node 22.12 or later, MIT
with the same holder as Hino's `LICENSE`, and the versions of Hino's `devDependencies`. Differences:
`lib` has `DOM` and `DOM.Iterable`, and `src` uses nothing of Node, so that it runs in a browser and on
Cloudflare Workers.

```
src/index.ts      what is exported
src/client.ts     createClient, the parsed layer, the shortcuts
src/fetch.ts      the caching fetch
src/cache.ts      key, tags, entry, freshness, what may be stored
src/network.ts    timeout and retries
src/store.ts      Store, memoryStore
src/body.ts       request bodies, parsing answers
src/errors.ts     ToriokiError
src/events.ts     the events of a client
src/reactive.ts   createQuery
src/svelte.ts     query for Svelte 5
test/
```

`package.json`: name `torioki`, version `0.1.0`, exports `.` and `./svelte`, `sideEffects: false`,
`files: ["dist"]`, no dependencies, `svelte >=5.7` as an optional peer dependency. Dev dependencies
beyond Hino's: `svelte`, `@sveltejs/vite-plugin-svelte`, `hinojs` (for the store test).

The version is 0.1.0 from the first commit, and is tagged and released once, in step 10.

## Steps

The chat runs on Sonnet. A step marked Fable or Opus is done by a subagent that the chat starts with
that model (the Agent tool's `model`), with this file and the step as its task. The chat checks what
comes back, with the tests and the type check, before the next step. If Fable's limit is hit, Opus
does the step, and the report says so.

Every step ends with `pnpm test`, `pnpm typecheck` and `pnpm lint` passing, and one commit on `main`.

| # | Step | Model | Done when |
|---|---|---|---|
| 1 | **Set up.** `git init` on `main`, `package.json`, the TypeScript, Biome and vitest files, `.gitignore`, `LICENSE`, an empty `src/index.ts`, `pnpm install`. Make the public repository `pavlovt/torioki` and push the first commit, with this file. | Sonnet | `pnpm test`, `typecheck`, `lint` and `build` run; the repository is on GitHub. |
| 2 | **Store.** `Store`, `StoreFill`, `memoryStore`. | Sonnet | Tests: lifetime, least recently used goes first, a claim that `set`, `delete` and `deleteTags` make worthless, `fill()` with no value. |
| 3 | **Network.** `src/network.ts`: timeout, retries, signals. `src/errors.ts`. `src/events.ts`. | Sonnet | Tests with a fetch written for the test: which failures and statuses are tried again, the body rule, abort wins over retry, the delay. |
| 4 | **The caching fetch.** `src/cache.ts` and `src/fetch.ts`: steps 1 to 9 above, with `invalidate`, `peek`, `set`, `subscribe`, `cacheInfo` and `cache.enabled` on the lowest layer. | Fable | A test for each rule of "The caching fetch", "What may be stored" and "Tags and dropping", among them: the safety rule, a drop while a request runs, callers who share a request, `304`, `staleIfError`, a store that throws. |
| 5 | **The parsed client.** `src/body.ts`, `src/client.ts`, `src/index.ts`: `createClient`, the call, the shortcuts, `raw`, `create`, bodies, parsing, `ToriokiError`, hooks. | Sonnet | Tests for each line of "The parsed client" and of the options table. |
| 6 | **The reactive layer.** `src/reactive.ts`, `src/svelte.ts`, the vitest setup for Svelte. | Fable | Tests of the logic with a test `createSubscriber`, and in Svelte with `$effect.root`: lazy, a change of source, `keepPrevious`, events from another query, the last reader goes, `refetch`, `invalidate`, `set`. |
| 7 | **Hino.** A test that runs the client on `memoryStore` of `hinojs/cache`, a type test that `CacheStore` fits `Store`, and a test that `api.fetch` works as the `fetch` of `hinojs/client` (see `D:\work\hino\docs\client.md`, "In tests"). | Sonnet | The three tests pass. If `hinojs` cannot be installed as a dev dependency, say so and test against `D:\work\hino\dist`. |
| 8 | **Review.** An independent read of steps 4 and 6 against this file: wrong answers given from the cache, one user's answer reaching another, races, leaks of listeners and timers. | Opus | A list of real problems, or none. Sonnet fixes the small ones; a problem of design goes back to Fable. |
| 9 | **Write-up.** `README.md` (what it is, install, the call, the cache, Svelte, Hino, re-runes, limits) and `CHANGELOG.md`. Every sample in the README is type-checked or run in a test. | Sonnet | The files are there and the samples compile. |
| 10 | **Release 0.1.0.** Annotated tag `v0.1.0`, push `main` and the tag, `gh release create v0.1.0 --verify-tag` with the changelog section. | Sonnet | The release is on GitHub. `npm publish` is the user's: it needs their npm login. |
| 11 | **Documentation site.** A docs site in the layout of Hino's, a page and a card on `pavlovt.github.io`, and torioki in `SITES` of `search.js`. | Sonnet | The live pages show it. Ask the user before starting: it changes another repository. |

## After 0.2: every framework, and the server

Asked by the user on 2026-12-28, after 0.2.1: fill what is missing against ofetch, axios and TanStack
Query; support React, Vue and Angular by themselves, without re-runes; and support Next.js, SvelteKit
and Nuxt, with server rendering.

Versions on that day, to read the docs of before a step: Svelte 5.63, SvelteKit 3.7, React 19.3,
Next.js 16.5, Vue 3.5, Nuxt 4.7, Angular 22.3.

### What is written once

Three things, and every framework uses them.

1. **The reactive core.** `createQuery(createSubscriber)` of `src/reactive.ts` stays the only place where
   a query is worked out. The entry of a framework gives it one function, and is a few lines.
2. **The server part.** One way for all of them: a client for each request, the answers awaited before
   the page is rendered, `api.dehydrate()` on the server and `api.hydrate(data)` in the browser. The
   entry of a framework only carries that data in the framework's own way.
3. **The tests and the example.** One list of cases for a query, `test/contract.ts`, run against every
   entry. One small Hino API in `examples/api`, and an app for each framework with the same pages and
   the same browser test.

What differs, and nothing else does:

| | Follows state with | Stops when | Waits on the server by | Carries the answers in | The request's client from |
|---|---|---|---|---|---|
| Svelte, SvelteKit | `createSubscriber` of `svelte/reactivity` | the last reader goes | `load` | the `data` of the page | the event of `load` |
| React, Next.js | `useSyncExternalStore` | the component goes | a Server Component that awaits | the props of `<Hydrate>` | React's `cache()`, and a provider |
| Vue, Nuxt | a `shallowRef` | the component or the scope goes | `onServerPrefetch` | Nuxt's `payload` | a plugin and `provide` |
| Angular | a `signal` | `DestroyRef` | `PendingTasks` | `TransferState` | a provider |

### The entries

```
torioki/reactive          createQuery and createAction, for a framework that is not here
torioki/svelte            query, action                                         (query is there)
torioki/react             useQuery, useAction, ToriokiProvider, useClient, Hydrate
torioki/vue               query, action, the plugin, useClient
torioki/angular           query, action, provideTorioki, injectClient           (with server rendering)
torioki/sveltekit         the client of an event, the hand-over to the browser
torioki/next              the client of a request, for Server Components
torioki/nuxt              a Nuxt module: the client, the payload, auto-imports
torioki/re-runes/react    query for rune files, with `@re-runes/react/reactivity`
torioki/re-runes/vue
torioki/re-runes/angular
```

One package and one version, each framework an optional peer dependency, as settled for the glue. If an
entry cannot be built with plain `tsc` (the Nuxt module and Angular are the ones to try), it becomes a
package of its own in `packages/`, with the same version.

**The API is the same everywhere:** `current`, `loading`, `error`, `refetch`, `invalidate`, `set`.

- Svelte, Vue and Angular: `query(api, source, options)`. The source is a function that reads state
  (runes, refs, signals), and is followed where the query is read.
- React has no state to follow, so there it is a hook: `useQuery(api, source, options)`. The source is a
  value given at each render. Equal values are one source, which `identityOf` works out already, so an
  object written in the component needs no `useMemo`.
- Angular needs an injection context where the query is made (or an `injector` option). Vue counts the
  components and scopes that read a query; a read outside any of them gives what is known and starts
  nothing, as in Svelte.
- Which client: in a browser, one that a module exports. On a server that renders pages, the request's
  own, from the framework's context (`useClient()`, `injectClient()`, the `data` of a page). A module's
  client must never render a page on a server: the next visitor would read it.

Not the same as SvelteKit's remote functions: those call functions of the SvelteKit server, and torioki
calls an HTTP API. A remote function may use a torioki client to call the API.

### What the core gets first

Step 16. Everything after it depends on these.

- **The client remembers the parsed answers, not each query.** Today a query keeps the answers of its
  own sources (`remembered`). They move to the client, so a query that is made later, in another
  component or page, shows a known answer at its first read, with no `initial` in between. The rules of
  today stay: an answer that is not cached is shown only while it is read, and what is shown is dropped
  when its key or scope turns out to be another.
- **Why:** the first read has to give the data at once, or the page in the browser differs from the
  HTML of the server. The store may be asynchronous, and so are the key (a hash, a scope) and the
  hooks. Only a memory of what was already parsed can answer at once.
- **`api.dehydrate()` and `api.hydrate(data)`.** What that memory holds, as plain data, and back. An
  answer that was hydrated counts as fresh at its first read, whatever the `staleTime`: the server
  fetched it a moment ago, and the page makes no request while it hydrates. After that the usual rules.
- **`load()` of a query.** Fetches now for the present source, also on a server, and gives the data. It
  never rejects. This is what `onServerPrefetch` and `PendingTasks` wait for.
- **The rule of the server.** A read on a server never starts a request. It shows what the request's
  client knows, or `initial`.
- **The same object** for `current` when a refetch brings the same text.
- **`torioki/reactive`** exports `createQuery`, and `test/contract.ts` holds the cases that every entry
  has to pass.

### Choices made in step 16

Where the text above was silent or did not fit the code. Each takes the side that cannot show another
visitor's data.

- **The memory is `src/memory.ts`, one for each client object.** A client made with `create()` has its
  own: it has other defaults, and may be another visitor's. `raw()` fills it after it has parsed an
  answer, so a plain `api()` call in `load` or in a Server Component is known to a query. `api.set`
  fills it with the value itself.
- **A client whose cache is shared remembers nothing** (`family.shared`: not a browser, and no
  `shared: false`). Before the key is known, nothing says whose an answer is, and on a server no load
  ever comes to check it. There `api.known()` gives nothing, and `dehydrate()` and `hydrate()` throw
  with a message that says to make a client for the request. So a request's client that uses a store
  the requests share, with a `scope`, has no hand-over. Step 17 or 20 may need a way to say "this
  client object is one visitor's" apart from `shared`, which is about the store.
- **The answers did not all move.** The query keeps its own `remembered` (and `max`) as before, for a
  shared client and for answers that are not cached, which are shown only while it is read. It asks
  the client first, because the client follows every event. Every test of step 6 passes unchanged.
- **A call is known by how it is written**, not by its key, which is asynchronous: the method, the URL
  with the query (sorted, as in a key), and the options of the call that may say whose the answer is.
  `timeout`, `retry`, `signal`, the hooks, `staleTime` and the like do not count; of `cache` only
  `scope`, `vary` and `key`. The options of the client do not count either: the memory is the
  client's. A `Request` is not remembered, because its headers are not seen. `identityOf` moved to
  `src/identity.ts` for this.
- **A URL of the client's own origin is known by its path.** The server may see `http://internal:3000`
  where the browser sees the site. A key and tags have the origin in them, so `dehydrate()` carries
  neither: `{ v: 1, answers: [{ name, url, data }] }`.
- **A hydrated answer has no key until a query has loaded it.** The first load asks `api.where`,
  takes that place as the answer's, and stops there. Until then any drop removes it from the memory,
  and so does a `set` for the same path and query.
- **"Fresh at its first read" is five seconds from `hydrate()`** (`HYDRATED_FRESH`), not one read: two
  queries of one answer, and a component that hydrates a moment later, must not ask either. In that
  time `loading` is false from the first read, so the HTML is the same. A hydrated answer is not
  written to the store: after the first load the next check asks the server.
- **`hydrate()` while a query is read** shows the server's answer in that query. It is told through
  `api.onHydrate`, not through `subscribe`: a third kind of `ClientEvent` would break code that reads
  `event.tags` in an `else`.
- **The memory does not listen.** A listener would keep the client of each request alive in the events
  of a client they share. The events keep a log of the last 256 (`fetcher.changes(from)`), and
  the memory reads it before it answers. When more happened than the log holds, it forgets everything.
  An answer is taken only if it is the newest of its key since its call began: the entry of a `set`
  is compared by identity, through a `WeakRef` in the log.
- **500 answers at most** (`MAX_KNOWN`), the one used longest ago first. No option yet.
- **The same object** is kept by comparing the parsed data (`sameData`: plain objects and arrays by
  what is in them), not the text: the text would have to be kept beside the data. `set(value)` of a
  query still shows the value itself.
- **`load()`** is the load a reader starts, not a `refetch`: a fresh answer that is kept makes no
  request. It joins a load that runs, and gives what `current` is then.
- **A read with nobody following**, as on a server, asks the client again while the query has nothing,
  so a query that was read before `load` had finished still shows the answer.
- For the layer above, the client got `known`, `forget` and `onHydrate`; the fetcher `put`, `changes`,
  `address` and `shared`; `cacheInfo` has `place` (the key, the tags and the scope of the entry).
- **`test/contract.ts`** takes an entry as `{ state, mount }`: state that the framework follows, and a
  query read as a component reads it. That fits a hook, where a query cannot be made outside a
  component. `test/support/plain.ts` is the entry with no framework, and the Svelte one is at the end
  of `test/svelte.svelte.test.ts`. The cases of a server are in `test/memory.test.ts`, because an
  entry cannot be run as a server in the same test run.
- `examples/vanilla` was built after the step, on the pages of the other apps.

### Steps

As before: every step ends with `pnpm test`, `pnpm typecheck` and `pnpm lint` passing, and a commit on
`main`. A step that adds something a user can call also ends with its page in `docs/`, a line in the
changelog, a minor version with its tag and release, and the website (`pnpm website`). Each framework
step adds an app in `examples/` that runs the shared browser test.

A step marked Fable: switch the chat to Fable for it, or start a subagent with that model. Opus: the
`opus` agent. The rest is Sonnet.

| # | Step | Model | Done when |
|---|---|---|---|
| 12 | **The example.** `examples/api`: a small Hino API with a list that has a filter, one record, a write, a sign-in with a cookie, and an event stream that says "changed". `examples/sveltekit`: an app on it with what torioki has today, and a Playwright test of its pages in `examples/shared`. Move `hinojs` to the present version. Test a client shared between requests on Cloudflare Workers. | Sonnet | The app and the test run. What was awkward or broke is listed under "Found in the example" here, and the steps below are changed where it says so. |
| 13 | **The client's gaps.** `ignoreResponseError`, as in ofetch: a bad status is given, not thrown. The type of the answer follows `responseType`. `Retry-After` sets the wait before a retry, with a cap. Fields that are not of `RequestInit`, such as Node's `dispatcher`, reach `fetch`. A plain object with a `File` or a `Blob` in it is sent as `multipart/form-data`, as Hino's client does. `retry: { idempotencyKey: true }` adds an `Idempotency-Key` and lets a `POST` be sent again. | Sonnet | A test for each, and the pages of the docs. |
| 14 | **Signing in again.** A hook for a `401`: it runs once for all the calls that wait, then each request is built again, so that `headers` runs again, and is sent once more. A second `401` is given as it is. Not for a body that cannot be sent again. Nothing of the `401` is stored. | Sonnet | Tests: ten calls and one refresh, a refresh that fails, a shared request, a cached call. |
| 15 | **Typed Hino calls in a query.** In Hino: a function that gives the URL, the method and the body of a typed call at once, without sending it. In torioki: a source may give that. | Sonnet | `query(api, () => client.users.get.request({ params }))`, or the name Hino gives it, works and is typed. Ask the user before starting: it changes Hino. |
| 16 | **The core for every framework.** Everything under "What the core gets first". | Fable | The Svelte entry passes `test/contract.ts`. Tests: a second query shows a known answer at its first read, a hydrated answer makes no request, a read on a server starts nothing, `load()` on a server, an answer that is not cached is not carried. |
| 17 | **SvelteKit.** `torioki/sveltekit`: the client of an event in one call (its `fetch`, the origin, `shared: false`), and the hand-over. Check first: what SvelteKit 3 replays of `event.fetch` in the browser, Svelte's `hydratable`, and remote functions. This proves the server part with the entry that exists, before three more are built on it. | Sonnet | In `examples/sveltekit` the HTML has the data, the page makes no request while it hydrates, and a write loads the list again. |
| 18 | **More of a query.** `refetchInterval`. `select`. `set` with a function of the old value. `stale` and `storedAt`. The state of a write: `action(api, fn)` gives `run`, `pending` and `error`, from `createAction(createSubscriber)`; `change(value, write)` of a query shows the value now and puts the old one back when the write fails. | Sonnet | A case for each in `test/contract.ts`. |
| 19 | **React.** `torioki/react`. Try first, and write down what was found: `StrictMode`, a render that is thrown away, a source that changes in a render, a snapshot that stays the same object. If a read in a render must change nothing, the core gets a way to ask what a source would show without going over to it, and goes over in an effect. Then `useQuery`, `useAction`, `ToriokiProvider`, `useClient` and `Hydrate`. `examples/react` is a Vite app. | Fable | The contract and the browser test pass, also in `StrictMode`. |
| 20 | **Next.js.** `torioki/next`: the client of a request for Server Components, one for each request through React's `cache()`, with the visitor's cookies. The page awaits its calls and gives `api.dehydrate()` to `<Hydrate>`, which fills the client of the Client Components on the server and in the browser. Check first what Next.js 16 does to `fetch` and to caching. | Fable | In `examples/next` the HTML has the data, no request while it hydrates, a write loads the list again, and two visitors at once never see each other's data. |
| 21 | **Review.** An independent read of steps 14, 16, 19 and 20: one visitor's answer reaching another through the memory or `dehydrate`, a module's client used on a server, races between a refresh and a shared request, listeners that stay. | Opus | A list of real problems, or none. Sonnet fixes the small ones; a problem of design goes back to Fable. |
| 22 | **Vue.** `torioki/vue`: `query` and `action` on a `shallowRef`, the readers counted by component and scope, the plugin and `useClient`. On a server a query in `setup` waits with `onServerPrefetch`. `examples/vue` is a Vite app. | Sonnet | The contract and the browser test pass. If counting the readers does not hold, it goes to Fable. |
| 23 | **Nuxt.** `torioki/nuxt`: a module that makes the client of the request (`useRequestFetch`, the origin), puts `api.dehydrate()` in the `payload`, hydrates in the browser, and imports `useClient` and `query` by itself. | Sonnet | In `examples/nuxt`, as for Next.js. If the module cannot be built with `tsc`, it is a package of its own. |
| 24 | **Angular.** `torioki/angular`: `query` and `action` on a `signal`, ended by `DestroyRef`; `provideTorioki` and `injectClient`. On a server: the origin and the cookies from the request, `PendingTasks` while a query loads, and the answers in `TransferState`. | Sonnet | The contract passes. In `examples/angular`, with server rendering, as for Next.js. |
| 25 | **re-runes.** The three entries, each one line. Settle the open question: is state that is read in a getter during a render followed. Then re-runes' docs point to torioki where they point to TanStack Query. | Sonnet | The contract passes with each. Ask the user before changing re-runes' docs. |
| 26 | **Review of the server part.** Steps 17, 23 and 24 against the same questions as step 21, and the docs of all the frameworks read as one. | Opus | A list of real problems, or none. |
| 27 | **The server's word, and the browser's memory.** An option that follows `Cache-Control: max-age`. A store in the browser that survives a reload, emptied when the user signs out. Events between tabs. | Sonnet | Tests, and the pages of the docs. |
| 28 | **Streams.** A reader for event streams and for lines of JSON, and a helper that drops a path when an event says "changed". | Sonnet | The example's pages follow a change made in another tab. |

### Found in the example

Step 12, with a SvelteKit app on what 0.2.1 has. All the browser cases passed. What was awkward:

- `initial` from `load` is shown for every source of the query, not only the one it was loaded for, so
  `keepPrevious` is needed to hide it while another filter loads. Step 17 hands the answers over instead.
- The browser asks again right after a page that came with its data. Step 17.
- The page data has to be passed through `untrack` to `initial`. Step 17.
- Following a change made elsewhere is an `EventSource` and an `api.invalidate` by hand. Step 28.
- A shared client on Cloudflare Workers works in `workerd` (`examples/workers`).

### Found in step 17

- SvelteKit 3 replays `event.fetch` of a universal load for a `Request` too: it takes its URL and headers apart
  and matches as for a string (`client.js` of Kit). A server load replays nothing: its answers go in `data`.
- Svelte's `hydratable` and remote functions are not used. The `data` of a load carries `api.dehydrate()`, which
  works without experimental options.
- A page needs a client of its own on the server, because a module's client remembers nothing there. The core
  got an internal `forRequest(api, defaults)`, which `pageClient` and, later, the React entry use.
- Without runes in the library, a component writes two lines to take the answers (`hydrate`, then in
  `$effect.pre`). A rune file in the package would save one, at the cost of a second kind of build.

### Choices made in step 18

- `set` and `change` write one after another, so a function of the old value loses nothing.
- `change` puts the value before back and then drops the path, so that the server says what is so.
- `run` of an action never rejects, as `refetch` does (but with `{ throw: true }`, since U-26); `change` throws, so that an action around it sees it.
- Types: a query with `select` has signatures of its own, between the first and the last of `CreateQuery`.
- `select` runs at each read and keeps its object while the result says the same.
- `refetchInterval` asks with `reload`, waits from the end of the last request, and pauses on a hidden page.

### Found in step 19

Tried with React 19.3.1 and its test renderer, before the entry was written.

- **`StrictMode`** runs a render twice, with the same refs and memos, and the initializer of `useState` twice.
  At the first mount it runs every effect, and the `subscribe` of `useSyncExternalStore`, then their
  cleanups, then both again. A production build does none of it.
- **A render is thrown away**: a transition whose tree suspends renders the components beside the one that
  waits, and their effects never run. So a read in a render that went over to the new source would stop the
  request of the page that is shown, and start one for a page that never comes.
- **A source that changes in a render** needs no state: `getSnapshot` may be another function at each render,
  and React reads the store through the one of the render. It calls it again before and after the commit, and
  whenever the store says it has changed.
- **A snapshot has to stay the same object** while nothing changed. React says "The result of getSnapshot
  should be cached" otherwise, and renders without end once the store tells it something.
- **A store that changes during the render of another component** gets "Cannot update a component while
  rendering a different component". `api.hydrate()` in the render of `<Hydrate>` did that to a query that
  was shown.
- An update of a store outside an event is rendered a moment later, not at once. The tests flush with
  `unstable_flushSync` of the test renderer, which also runs the effects of what it rendered.

So a read in a render must change nothing, and the core got the way to ask.

### Choices made in step 19

- **`createHookQuery(api, source, options)` in `torioki/reactive`**: `subscribe`, `snapshot(source, options,
  following)`, `go(source, options)` and the functions of a query. It is the same code as `createQuery`
  (`builder` in `src/reactive.ts`), with a source that is set. `snapshot` of the source the query is at
  gives what it has; of another, what it would show after going over: a known answer, the one before with
  `keepPrevious`, or `initial`. `go` goes over, and tells the listeners only when that shows something
  else than the snapshot said, which is when the source turns out to be unstable. `createHookAction` is
  `createAction` followed the same way. Public, because Preact and the like need the same.
- **`useQuery`** is `useSyncExternalStore` with `snapshot` of the source of the render, and an effect
  without dependencies that calls `go` after each commit. The query is made in a `useMemo` by the client.
  What it gives is the snapshot with the functions, the same object while the snapshot is the same.
- **The options are read at each render**, also `select`, `initial` and `refetchInterval`. The cache
  options count as a part of the source: with another `scope` it is another query, and `keepPrevious`
  shows nothing of the one before.
- **An object that is not plain in a source**: a hook cannot run its source twice, as `sync` does. `go`
  compares with the source of the commit before. The same but for such an object once: it goes over. At the
  next commit again: the query is off, with the error of the other entries. Two requests, three at most, are made before
  that. A render that brings the same object again clears it.
- **On a server `getServerSnapshot` is `snapshot(…, false)`**: `loading` is false for an answer that is not
  known, as in the other entries. The browser reads the same while it takes the HTML over, and then
  `loading` becomes true. Tried by hand in Chromium with `renderToString` and `hydrateRoot`: no mismatch,
  no request for an answer of `<Hydrate>`, one for an answer that was not handed over. No test of the
  repository does this: the browser test of step 20 has to.
- **`<ToriokiProvider client={api}>`** gives `api` in a browser, and on a server always `forRequest(api)`,
  made once for each render, also for a client that says `shared: false`: a module may have made it.
  `useQuery(api, …)` and `useAction(api, …)` below it take the client that the provider gives for `api`,
  so a component that imports the client of the module cannot render a page with it on a server. With no
  provider such a client knows nothing there, so the HTML has no data, and nobody else's. `useClient()`
  gives the client of the nearest provider, `useClient(api)` the one given for `api`.
- **The client of a render has no page to resolve a path against.** Without a `baseURL` of the client or of
  the provider it gets `http://torioki.invalid`: a query asks for nothing on a server, and an answer that is
  handed over is named by its path. A call that a component makes by itself there fails at that address.
- **`<Hydrate data>`** calls `api.hydrate()` in its render, once for each `data` object and client, so the
  queries below it read the answers at their first render. A query of a hook hears of it a microtask later.
  On a server with a client that serves every visitor it throws, and names the provider.
- **`torioki/react` is marked `'use client'`**, which plain `tsc` keeps at the top of `dist/react.js`.
- **The contract**: every case passes, also in `StrictMode`, with none changed. The entry of the tests
  leaves out the second run of a render in `StrictMode` when it reads the same: it is React's check, and
  the case of `keepPrevious` compares the reads by identity.
- **The browser test of `examples/react` runs against the dev server**: a built app has no `StrictMode`.
- **React 18** is allowed by the peer range. The job `floors` of CI runs the tests with 18.0.0; no app was run
  with it, and its test renderer leaves the second render of `StrictMode` out.
- **For step 20**: a `'use client'` file of the app renders `<ToriokiProvider client={api}>` around the
  root layout, with the client of the module. A Server Component awaits its calls with the client of the
  request and renders `<Hydrate data={api.dehydrate()}>` around its page: the data crosses as props. The
  client of the request is made with `cache: { shared: false }` and the visitor's cookies, through React's
  `cache()`; it is not the client of the provider, which is why a call has to be written in the page as in
  the query. A client object cannot be a prop of a Client Component. Suspense and streaming are not tried.

### Found in step 20

Read in the installed Next.js 16.5.3 (`dist/docs`, `dist/server/lib/patch-fetch.js`, `dedupe-fetch.js`,
`incremental-cache`) and tried with `examples/next`, before and while the entry was written.

- **Next.js replaces `fetch` on the server, twice over.** `dedupe-fetch` gives a second `GET` or `HEAD` of
  one render the answer of the first, when the URL and the headers are the same, through React's `cache()`.
  Only a `signal` in the second argument turns it off: the signal of a `Request` is not looked at, because
  every `Request` has one. torioki calls `fetch(request, init)`, and `init` has a signal only with a
  `timeout`, so without help a `reload` or a call after a write in the same render would get the old answer.
- **`patch-fetch` is the cache between requests.** Nothing is kept by default since Next.js 15 ("auto no
  cache"), and a request with a `cookie` or `authorization` header after a request-time API is never kept by
  default. It is kept with `cache: 'force-cache'`, `next: { revalidate }`, or a `fetchCache` of the route
  (`'default-cache'`, `'force-cache'`, `'only-cache'`). The key has the URL, the method, the body and the
  headers. `cache` and `next` in the second argument go before those of the `Request`, and a `cache` of
  `'default'` counts as none. `'no-store'` together with a `revalidate` is refused with a warning.
- **`headers()` and `cookies()` are asynchronous, and make the route dynamic.** While `next build` tries to
  render a page ahead, `headers()` throws an error of Next.js, which has to reach Next.js as it is. Called
  inside a call of torioki it came out wrapped in a `ToriokiError`, and the build failed.
- **`next/headers` has no `exports` in its `package.json`**, so plain Node and `tsc` with `NodeNext` want
  `next/headers.js`. Next.js bundles that the same way.
- **React's `cache()` keeps nothing outside a Server Component render** (plain Node, the tests): the function
  runs at each call.
- **The App Router renders with its own copy of React.** A package of `node_modules` is bundled for Server
  Components, so `cache` of `react` and the `'use client'` at the top of `dist/react.js` are both seen. The
  build needed nothing for the package of the workspace.
- **A production build reports a page that differs from the HTML** as "Minified React error #418", an
  uncaught error of the page, and renders that part again. Tried with a line that differs on purpose: the
  browser test fails on it.
- **Next.js type-checks with the `typescript` package while it builds.** The example turns that off and
  checks with `tsc` of the workspace, which is version 7.
- Telemetry is read from `NEXT_TELEMETRY_DISABLED` when the build and the server start.

### Choices made in step 20

- **`requestClient(options)` gives a function, and the function gives the client**: `export const serverApi =
  requestClient({ origin })` in a module, `const api = serverApi()` in a Server Component. The function is
  React's `cache()` around the making, so it is not asynchronous, and a layout and a page get the same
  client. Outside a render each call makes a new one: nothing is shared, and nothing is joined.
- **`origin` is required, and the app says it.** Next.js has no origin of the site that can be trusted: the
  `Host` is the visitor's. A path is resolved against it (`baseURL` defaults to it). Without one the
  function throws when it is called, not when the module is loaded, so a build without the setting works.
- **The cookies go only to `origin`.** The raw `cookie` header of the request, from `headers()`, is set in a
  `fetch` around the app's, only when the URL that is sent has that origin and the call has set no cookie.
  It is not a header of the client, which would go with any URL. Nothing else of the request is passed.
  A redirect to another origin loses it in Node's `fetch` (undici); a test with two servers holds that.
- **`headers()` is asked when the client is made**, so its error reaches Next.js. A page that calls
  `serverApi()` is therefore always rendered for its request, also when it makes no call.
- **It opts out of Next.js's `fetch`**: the signal of the `Request` is given in the second argument, and
  `cache: 'no-store'` is sent unless the call names a `cache` of `fetch` or `next`. `fetchCache =
  'force-cache'` of a route still overrules it, which the docs say.
- **A `store` in the options is left out and the client says `shared: false`**, as `eventClient` does.
- **Nothing new in `torioki/react` or the core.** `<Hydrate>` and `<ToriokiProvider>` are imported from
  `torioki/react` in a Server Component as they are; `torioki/next` has no `'use client'` and exports only
  `requestClient`.
- **The peer range is `next >= 16`**. It needs React 19 for `cache()`. The job `floors` of CI runs the tests with
  16.0.0, which mock `next/headers`, and checks the types; the app was run only with 16.5.3.
- **The example does not call `router.refresh()`** after signing in or out: its answer may come after a
  write and would bring the list from before, which `hydrate()` shows as fresh. `api.invalidate()` is enough
  there. The `[id]` of a page is checked to be a number before it is a part of a path.
- **`data-ready` of the example is set in an effect**: the HTML of the server has the data before the page
  can be used.
- **The browser test** got two cases for every app that renders on a server. Four visitors ask for their
  pages at once, five times, and none has the name or the todo of another. And while a page is taken over,
  any error or warning of the console and any uncaught error fails the test, now with a todo of the
  visitor's own in the list.
- **Not tried**: `<Suspense>` and streaming, `cacheComponents`, Server Actions, Route Handlers, the edge
  runtime, a deployment with more than one server, back and forward in the browser. That `cache()` gives
  one client for each request is React's and Next.js's word: no test of the repository counts the clients.

### Found in step 21

The independent read found five problems of design. Each was reproduced with a test that failed first
(`test/review-21-design.test.ts`), and each choice takes the side that cannot show another visitor's data.

- **`dehydrate()` leaves out an answer of a call with headers, a `scope` or a `key` of its own.** Its
  name held them as plain text, a token among them. The other way, a name without the values, was not
  taken: the browser would then show an answer for whatever token or scope its call has, and a name made
  of a hash of a token can still be checked against a guess. Any header counts, not only those of the
  credential list: nothing says which header of an app is a secret. `vary` is names, and stays. The body
  and the URL stay in the name: the browser writes the same, and the answer is in the page anyway. In one
  client such an answer is still known to a second query. Hydration: the entries render from what was
  handed over (`<Hydrate>`, `pageClient`), so the server shows what the browser can. A page rendered by
  hand with the client of the request itself, and a query that the server loaded with `load()`, can still
  show in the HTML what was not handed over: the docs say so, and say to put what says whose the calls
  are in the client. Not remembering such an answer outside a browser was tried in thought and left: the
  tests and a Node app use a `shared: false` client as a browser has it.
- **A rollback of `change` goes back to what was saved last.** Each change that wrote is kept while any
  runs, with the change whose value it found. One that fails walks back over those that failed too. It
  writes only while its own value is still what the query shows: not over a later change, a `set` or an
  answer of the server.
- **No rollback after a drop.** The events got `begin()`: a drop counts from when it is called, not from
  when the store has finished (`dropsBegun(api)` in `src/client.ts`, not a member of a client). A change
  notes the count when it is called. If it differs when the write fails, or after the value before was
  written, nothing is put back: the value that was not saved is no longer shown, the memory forgets the
  call, and the path is dropped. The cost: a change that fails while any other drop of the client began,
  also one of another path, shows `initial` until the server has answered. Counting only the drops that
  touch the query's tags needs a log of the drops that began, and was left.
- **The server is asked once, when the last of the changes that overlap has ended**, not after each
  failure: the drop of the first would have stopped the rollback of the second.
- **`hydrate()` compares times.** Not taken: an answer older than the one of a call of this client, or
  than the hydrated one it has; an answer stored at or before the time the last drop began; after a drop,
  an answer without `at`. Taken but not fresh: an answer older than a minute (`HYDRATED_RECENT`), which a
  query shows with `stale` true and asks for, so that a page built ahead shows what its HTML has. With no
  drop and no `at`, it is from now, as before.
- **Clock skew.** `at` is the server's clock, the drop and the client's own answers the browser's. A
  server that is ahead is the unsafe side, so the memory keeps by how much an `at` has been later than
  now (`ahead`, the least the difference can be) and takes it off every `at` before it compares. The
  first page of a visit sets it. A browser that is ahead asks once more. What stays open: a browser that
  is behind by more than its pages have shown, and a page fetched ahead for one visitor that is first
  shown after another signed in without a drop in between. Closing these needs the time of the fetch by
  the browser's own clock, which `hydrate()` is not told: the entries of the frameworks could pass it
  (step 26 reads them).
- **`api.set` and a credential of `onRequest`: fixed now, narrowly.** On a shared client, for a call with
  no `scope` and no `key`, `set` runs the `onRequest` hooks on a copy of the request and writes nothing
  when a credential was added. It breaks no call that was safe, and waiting for step 36 would have left
  a `set` that gives one visitor's answer to all. The key was still that of the call before the hooks,
  and `peek`, `keyOf` and `where` still ran none. Step 36 decided it: all four run the hooks as a call
  does, and the copy is gone.
- Changed for a user: 0.15.0. A test of step 16 that hydrated a page from before a drop now fetches one
  after it.

### Examples

Asked by the user on 2026-12-28: an example for each integration, and enough of them for everything. An
example is part of its step: the step is not done without it. All of them are in `examples/`, run against
the built package, and are tested in CI without any account, key or network.

| Folder | Shows | Step |
|---|---|---|
| `api` | The Hino API that the apps call | 12 |
| `shared` | The browser test that every app passes | 12 |
| `node` | Small scripts, one for each subject: calls, errors, the cache, dropping, hooks, retries, signing in again, a shared cache on a server, stores | 12, then with each step that adds something |
| `workers` | A client shared between requests on Cloudflare Workers | 12 |
| `hino` | The typed client, Hino's stores, typed calls in a query | 12, 15 |
| `openapi` | `createClient<paths>()`, typed by an OpenAPI document, with `params` for `{id}`; `torioki paths` writes the paths as one object; openapi-fetch over `api.fetch` | asked on 2026-12-28 |
| `vanilla` | `torioki/reactive` with no framework | 16 |
| `svelte`, `sveltekit` | Svelte by itself, and with server rendering | 12, 17 |
| `react`, `next` | React by itself, and with server rendering | 19, 20 |
| `vue`, `nuxt` | Vue by itself, and with server rendering | 22, 23 |
| `angular` | Angular, with server rendering | 24 |
| `re-runes` | A rune file in React, Vue and Angular | 25 |
| `offline` | The browser store, and events between tabs | 27 |
| `live` | Streams, and a page that follows changes | 28 |

The examples of the AI integration are in its own section.

### Still later

Infinite and paged queries. Devtools. Suspense and `use()` in React, and streaming from the server.
The Pages Router of Next.js beyond `<Hydrate>`, which it can use as it is. Upload and download progress.
Record and replay.

## AI integration

Asked by the user on 2026-12-28. It is two things, and both are kept.

1. **torioki in an app that calls a language model.** Streamed answers, an answer kept by the body of its `POST`, rate limits, the tools of an agent, the official SDKs, a chat page in every framework, Hino on the server.
2. **torioki for an AI coding assistant that writes code with it.** `llms.txt`, a page of rules, the docs inside the package, as Hino and re-runes do.

torioki stays a fetch client with no dependencies. Almost all of this is examples, rules and docs. The code that is added: one reactive function (`stream`), three header names in the safety rule, and one header for retries.

### What is there already, and what was checked

- **`api.fetch` is the `fetch` of an SDK.** Type-checked against `openai` 7.82, `@anthropic-ai/sdk` 1.25, the AI SDK (`@ai-sdk/openai` 4.0, `typeof globalThis.fetch`) and the HTTP transport of `@modelcontextprotocol/sdk` 1.32. The SDKs call it without `this`, which works.
- **An answer of a `POST` is kept by its body**, when the call has `cache: true` or cache options. An SDK never gives those, so its `fetch` is a wrapper of one line:

```ts
const model = createClient({ invalidates: false }) // a model call changes nothing on the server
const openai = new OpenAI({
  maxRetries: 0, // one side retries, not both
  fetch: (input, init) => model.fetch(input, { ...init, cache: { staleTime: 3_600_000, scope: 'service' } }),
})
```

- **A stream is never stored**, and the time limit ends with its headers (`src/network.ts`). `api.post` gives the stream for `text/event-stream` and for lines of JSON.

### What it needs from other steps

- **Step 13:** `Retry-After`, with a cap. Add `retry-after-ms`, which OpenAI and Anthropic send; it wins over `Retry-After`. Not in the defaults: `529` (Anthropic's "overloaded") and `POST`. A model client says `retry: { attempts: 3, methods: ['POST'], statuses: [429, 500, 502, 503, 504, 529] }`. A model call that is sent twice is paid twice and changes nothing else.
- **Step 18:** `createAction`. `stream` below is an action whose answer comes in parts: its first argument, `run`, `pending` and `error` mean the same.
- **Step 28:** the reader. This section needs this shape; step 28 may choose other names:

```ts
import { readEvents, readLines } from 'torioki'

interface ServerEvent { event: string; data: string; id?: string; retry?: number }
function readEvents(from: Response | ReadableStream<Uint8Array>): AsyncIterable<ServerEvent>
function readLines<T = unknown>(from: Response | ReadableStream<Uint8Array>, parse?: (line: string) => T): AsyncIterable<T>
```

  - `data` is text, not parsed: OpenAI ends a stream with `data: [DONE]`, which is not JSON.
  - Comments and events without data are skipped. `event` is `'message'` when the server names none.
  - Leaving the loop closes the connection.
  - An abort is thrown as it is. A connection that is lost in the middle throws a `ToriokiError` of kind `'network'`.

### Public API

One function is new. It is in `torioki/reactive` as `createStream(createSubscriber)`, and in each entry: `stream` in `torioki/svelte`, `torioki/vue`, `torioki/angular` and the three of re-runes, `useStream` in `torioki/react`.

```ts
function stream<Input, Part, Value = Part[]>(
  api: Client,
  open: (input: Input, signal: AbortSignal) => AsyncIterable<Part> | PromiseLike<AsyncIterable<Part>>,
  options?: {
    initial?: Value                              // [] when left out
    reduce?: (value: Value, part: Part) => Value // adds the part to the list when left out
  },
): Stream<Input, Value>

interface Stream<Input, Value> {
  readonly current: Value   // what has come so far
  readonly pending: boolean // from run() until the stream ends
  readonly error: unknown   // what the last run threw; `current` stays
  run(input: Input): Promise<Value> // the whole value; it never rejects
  stop(): void              // ends the request; `current` stays
  reset(): void             // stops, and `current` is `initial` again
}
```

```ts
const answer = stream(
  api,
  async (question: string, signal) => readEvents(await api.post('/chat', { question }, { signal })),
  { initial: '', reduce: (text, event) => text + JSON.parse(event.data).text },
)
```

How it works:

- A new `run` aborts the one before. A part of an older run is never taken.
- `stop()` and `reset()` abort with the signal that `open` got. A stopped run resolves with what had come.
- It stops when a query of that framework would: the last reader goes, or the component does.
- A failure is in `error`, and `current` keeps what came. Nothing is tried again by itself: half an answer cannot be continued.
- `current` changes at most once for the parts that one read of the network brought.
- The messages of a conversation are the app's own state. The example keeps them in a list.

Two small changes in the client:

- **The safety rule also sees `x-api-key`, `api-key` and `x-goog-api-key`.** Today a call with `x-api-key` (Anthropic's header) is stored on a shared server with no `scope`. This changes behaviour: such a call is no longer cached until it has a `scope` or a `key`. It gets a line in the changelog and a minor version.
- **`retry-after-ms`**, as said under step 13.

### The rules

What is kept:

- A `POST` to a model only when the call says so. Its key has the URL, the `scope`, the `vary` headers and a hash of the body and its content type. The model, the messages and the temperature are in the body, so they are in the key.
- Only an answer with a status of 200 to 299. A `429` or an error body is never stored.
- A header that changes the answer and is not a credential, such as `anthropic-version` or `OpenAI-Organization`, goes in `vary`.

What is never kept:

- A streamed answer: not in the store, not in the client's memory, not in `dehydrate()`. The `current` of a `stream` is only in that object.
- A call that names state on the provider's side by an id: a thread, a `previous_response_id`, a file that may change. The same body would then give another answer.
- A call whose tools do something, or search the web.

Whose answer is whose, on a shared server:

- **The call from your server to the provider.** The key is the service's, so `scope: 'service'` is right when the answer depends on nothing but the body. It is wrong when a header says who asks.
- **Your own route**, such as `/chat` behind a cookie. `scope` is the user's id, when the route adds anything of the user that the body does not show: a system prompt, their documents, a memory. When in doubt, the user's id.
- **In a browser** the memory is one visitor's, as always.

Also:

- A model client has `invalidates: false`. Without it, every call that is not cached drops the kept answers of the same path, and every stream is such a call.
- With a temperature above 0 a kept answer is one of many. "Try again" is `cache: 'reload'`.
- A provider's key is never in the code of a browser. The browser calls your route, and the examples do it that way.
- Only one side retries: the SDK with `maxRetries`, or torioki with `retry`.

### Examples

All of them run in CI with no key and no network. `examples/ai` has its own `package.json`, so the root package gets no SDK.

**The fake model, `examples/ai/model`.** A plain Hono app, given to a client as `fetch: model.request`, so no port is opened. It is not a Hino app: `data: [DONE]` is not JSON, and Hino's `@Sse()` writes JSON. It speaks three wire formats:

- OpenAI's: `POST /v1/chat/completions`, also streamed, and `POST /v1/embeddings`.
- Anthropic's: `POST /v1/messages`, streamed as named events.
- Lines of JSON: `POST /api/chat`, as Ollama.

Its answer is a function of the last message, word by word, with no chance and no clock. Words in the message make it misbehave: `[429 x2]` (with `retry-after-ms`), `[529]`, `[cut]` (the connection ends in the middle), `[slow]`, `[tool search open]` (it asks for a tool). `model.calls` says what it got, and whether a client closed a stream.

| Folder | Shows | Tested by |
|---|---|---|
| `ai/model` | The fake model | The real `openai` and `@anthropic-ai/sdk` read its answers and its streams |
| `ai/node` | Scripts, one for each subject: `cache-answer` (a `POST` kept by its body, embeddings, "try again"), `rate-limit` (`429`, `retry-after-ms`, `529`, an `Idempotency-Key`), `usage` (a hook that adds up the tokens; a kept answer costs none), `stream-events`, `stream-lines`, `stop` (an abort in the middle) | Two equal calls make one request; the wait is the header's; the model sees the stream closed |
| `ai/sdk` | `openai`, `@anthropic-ai/sdk` and the AI SDK, each with `api.fetch` as its `fetch` | Each SDK reads a kept answer; a stream passes through untouched; a `429` is tried again by one side only |
| `ai/tools` | An agent loop whose tools call `examples/api` through torioki: a read with `staleTime` is asked once however often the model wants it, a write drops it, a `ToriokiError` becomes text for the model. And the MCP client with `fetch: api.fetch` against Hino's `mcp()` | The number of requests the API got; the text the model got for a `404` |
| `ai/server` | Hino on the server: `POST /chat` with `@Sse()` streams from the model through a torioki client and passes the abort on; `POST /summary` is kept in a Hino store with `scope: 'service'`; `POST /advice` is kept for each user | `app.request`: two users never get each other's advice; a client that leaves ends the call to the model |
| a `/chat` page in `vanilla`, `svelte`, `sveltekit`, `react`, `next`, `vue`, `nuxt`, `angular` and `re-runes` | `stream` in each framework, on the route of `ai/server`, which `examples/api` mounts | `examples/shared/chat.spec.ts`, the same for all: the text comes in parts, Stop stops and the server sees it, a second question ends the first, a `429` shows an error and the next try works, leaving the page ends the request, the HTML of the server has no answer |

### For coding assistants

- **`docs/llms.txt`** is made from the lists of `docs/README.md` by `scripts/llms.mjs`, as in Hino. It is committed, and a test fails when it is not what would be written. `llms-full.txt` is made by the build. `scripts/website.mjs` uses the same functions for the copies on the site, which it writes already.
- **The docs are in the package**: `files` gets `docs/*.md` and `docs/*.txt`. An assistant reads `node_modules/torioki/docs/`, which matches the version in use. The examples are not in the package: they are apps, with lock files. `docs/examples.md` lists them by task, with links to GitHub at the version's tag.
- **`docs/for-agents.md`**, "torioki for agents": the rules in short, then for each habit the code it writes, what happens, and the code to write. The habits are those of axios, ofetch and TanStack Query:
  - no `.json()` and no `.data` on an answer;
  - `api.post(url, body, options)`, not `{ body }`;
  - no query keys, no `queryFn`, no provider in a browser;
  - `current`, not `data`; the source is a function in Svelte, Vue and Angular, and a value in React;
  - a write drops by itself, so no `invalidateQueries` after it;
  - retries are off until `retry` is set;
  - a `POST` is kept only with cache options on the call;
  - a cache on a server needs a `scope`, and a module's client never renders a page there;
  - a stream is read with the reader, and never kept.
- Every sample of that page is type-checked by `scripts/check-samples.mjs`. A wrong one is checked too: it has to fail with the error the page quotes.
- The page ends with a few lines to paste into `AGENTS.md`, `CLAUDE.md` or an editor's rules. They say where the docs are and name the five rules that are broken most. One page, not a file for each tool.
- **Types.** Every export and every option has a doc comment with one line of use, because an assistant reads `dist/*.d.ts`. A test fails when one has none.

### Left out, and why

- **No `torioki/ai`, no adapters for providers, no types of messages or tool calls, no `useChat`, no counting of tokens, no checking of structured answers.** That is an AI SDK. The formats change every few months, and the official SDKs take `api.fetch`. Reading a provider's parts is three lines, and the examples show them.
- **No kept or replayed streams.** An entry is one text with an end, and a stream has parts in time. The fake model covers the tests. It belongs with "Record and replay", later.
- **No cache by meaning** (a similar prompt gives a kept answer). It needs embeddings and a search, and it gives wrong answers.
- **No limit on calls at once, and no queue.** `Retry-After` covers a rate limit. For more there is `hinojs/resilience`.
- **No continuing of a stream that was cut.** No provider can. A feed with ids is continued in step 28.
- **No time limit for a stream that goes quiet.** The caller's signal ends it. Later, if asked for.
- **No WebSocket or realtime APIs.**
- **No test with a real model in CI.** It needs a key and money. Hino's `eval/` can be used for torioki later. Step 35 does a small one with no key.
- **No MCP server for torioki's docs.** `llms.txt` and the package's docs do the same with nothing to run.

### Steps

As before: each step ends with the tests, the type check and the lint passing, and a commit. The order, among steps 12 to 28:

- 29 right after step 12, so that every later page is in `llms.txt` by itself.
- 30 right after step 14. It needs step 13.
- 31 to 35 after step 28, in this order. They need the reader (28), `createAction` (18) and every framework's entry (19 to 25).

| # | Step | Model | Done when |
|---|---|---|---|
| 29 | **For assistants: the files.** `scripts/llms.mjs` with `--check`, taken from Hino's; `docs/llms.txt` committed; `llms-full.txt` from the build; `scripts/website.mjs` uses the same functions. `docs/*.md` and `docs/*.txt` in `files`. `docs/examples.md`, the examples by task, which each later step adds to. | Sonnet | The test of `llms.txt` passes. `npm pack --dry-run` lists the docs. The site's `llms.txt` is the same text. A patch version, because the package changes. |
| 30 | **Models, without streams.** The safety rule sees `x-api-key`, `api-key` and `x-goog-api-key`. `retry-after-ms`, if step 13 did not add it. `examples/ai/model`. `examples/ai/node`: `cache-answer`, `rate-limit`, `usage`. `examples/ai/sdk`. `examples/ai/tools`. `docs/ai.md`, "With language models": the wrapper, the rules above, rate limits, tools. | Sonnet | A test for each of the three headers, with and without a `scope`. The real SDKs read the fake model. Each script has a test that counts the requests. If Hino's `mcp()` cannot be mounted in `examples/api`, the MCP script is left out and the report says so. A minor version. Step 21 reads the change of the safety rule too. |
| 31 | **Models, with streams.** `examples/ai/node`: `stream-events`, `stream-lines`, `stop`. The stream cases of `examples/ai/sdk`. `examples/ai/server`, mounted in `examples/api`. The streams part of `docs/ai.md`. | Sonnet | The tests of the table above. The model sees every stream closed that a client left. |
| 32 | **`stream`.** `createStream` in `src/reactive.ts`, exported by `torioki/reactive` and by every entry (`useStream` in React). Cases in `test/contract.ts`. Its part of each framework's page. | Fable | The contract passes with every entry, in React also in `StrictMode`. Cases: a second `run` ends the first and none of its parts is shown, `stop`, `reset`, a failure in the middle keeps what came, the last reader goes, nothing of it is in `dehydrate()`, one change for one read. A minor version. |
| 33 | **A chat page in every app.** `/chat` in `vanilla`, `svelte`, `sveltekit`, `react`, `next`, `vue`, `nuxt`, `angular` and `re-runes`, and `examples/shared/chat.spec.ts`. | Sonnet | The same browser test passes in every app. What was awkward is listed here, as for step 12. |
| 34 | **For assistants: the page.** `docs/for-agents.md` with checked samples, the lines to paste, a doc comment on every export and option with its test, `for-agents` first in `llms.txt`. The README and the site say where an assistant should look. | Sonnet | The wrong samples fail with the quoted errors. The live pages show it. A patch version, so that the package has the page. |
| 35 | **Review.** Two parts. First, an independent read of steps 30 to 33: an answer of a model reaching another user through `scope: 'service'` or a missing key header, a kept answer dropped or given where it must not be, a `stream` that leaks a request, a listener or a part of an older run. Second, a test of the docs: an agent that gets only the packed package (its `docs/` and `dist/`) writes five small programs against the fake model: a kept `POST`, a stream, an SDK with `api.fetch`, a tool, a chat component. They must type-check and pass hidden tests at the first try. | Opus | A list of real problems, or none. Each program that failed names the page that misled, and Sonnet fixes the page. A problem of design goes back to Fable. |

## To 1.0

Asked by the user on 2026-12-28, at 0.6.0, with step 15 written and not yet committed: what is missing
for 1.0. This section is the answer. The user confirmed its scope ("What is in 1.0, and what waits") the
same day. The time of step 39, two weeks, was proposed and is not confirmed yet.

### What 1.0 promises

Before 1.0 a change that breaks something is a minor version. From 1.0 it is a major one. So 1.0 is a
promise that these stay as they are:

- What `torioki`, `torioki/reactive` and every entry of a framework that is there on that day export:
  the names, the options, their defaults and the types.
- The rules of "The caching fetch", "What may be stored" and "Tags and dropping", and the safety rule of
  a server.
- What is in a store and what a server hands over: the keys, the tags, the `Entry` and the data of
  `dehydrate()`. Both have `v: 1`, and an entry or a hand-over with another number is not used. A later
  format gets another number.

### What stands in the way

Found on 2026-12-28. The tests (424), the type check with the 78 samples of the docs, and the lint pass.
What is missing is not in them.

1. **A query still changes.** Step 18 adds to it (`select`, `refetchInterval`, `set` with a function,
   `action` and `change`). Step 19 may change how the core reads a source in a render. Steps 17 and 20
   are the first proof of the hand-over of a server, each with its framework.
2. **The newer code has had no independent read.** The only review, step 8, read steps 4 and 6. Signing
   in again, the memory of a client, `dehydrate()` and the keys of model providers in the safety rule came
   after it. The worst that torioki can do is give one visitor's answer to another, and these are the
   places where it could.
3. **Nobody has used it.** Every release up to 0.6.0 has the same date, and `docs/limits.md` says that it
   has had little use outside its own tests.
4. **Rules that would be frozen as they are.** "What to watch for" in `docs/limits.md` has three that
   are awkward and not decided: `api.set` and `set` of a query take the body from before an `onResponse`
   hook that unwraps it; `peek` and `set` do not run `onRequest`; a source that differs on every run asks
   without end, and nothing stops it. Decided in step 36, at 0.16.0: see "Choices made in step 36".
5. **The tests cover less than the description says.** "For the browser and the server": the browser
   test runs in Chromium only, the rest in Node 22, 24 and 26 and in `workerd`. Firefox, WebKit, Bun and
   Deno are not run. No coverage is measured.
6. **The docs of a stable release.** A doc comment on every export and option, with its test (step 34).
   No `SECURITY.md`. No page that says what a major version is. `docs/limits.md` still lists `Retry-After`
   as missing, and 0.3.0 added it.

### What is in 1.0, and what waits

In 1.0: the client, the cache, `torioki/reactive`, Svelte with SvelteKit, React with Next.js, and Hino on
both ends. Two entries that follow state in different ways (a subscriber, and `useSyncExternalStore`)
have then passed the contract, each with server rendering.

Next.js is in, although it adds an entry: `Hydrate` and the provider of `torioki/react` are proven only
by it, as step 17 proves the hand-over for Svelte. An entry is not frozen before its server part ran.

These wait for 1.x, because they add something and change nothing that is there:

- Vue, Nuxt, Angular and re-runes (steps 22 to 25), with their review (26). The risk that is taken: one
  of them needs something of the core that breaks. Then it is a major version.
- `Cache-Control: max-age`, the store of a browser, events between tabs (27).
- Streams, `stream` and the chat pages (28, 31 to 33), with their review (35).
- Everything under "Still later".

Confirmed by the user on 2026-12-28: Svelte, SvelteKit, React and Next.js in 1.0, the other frameworks
in 1.x.

### Steps

As before: every step ends with `pnpm test`, `pnpm typecheck` and `pnpm lint` passing, and a commit on
`main`. A step that breaks something is a minor version, with a line in the changelog that begins with
**Changed:** or **Breaking:**.

The order: 15, 17, 18, 19, 20, 21, then 36 to 40, with 34 before 38. Two steps of the earlier tables
change:

- **Step 21** also reads steps 17 and 18, and the change of the safety rule of step 30. Step 26 then
  reads only steps 23 and 24.
- **Step 34** moves before step 38. It needs nothing of the streams: the page for assistants covers what
  is there, and the stream steps add to it.

A page of the docs that is new is also on the website and in its `sitemap.xml`.

| # | Step | Model | Done when |
|---|---|---|---|
| 36 | **The rules that would be frozen.** Decide each of the three of point 4 above: change it, or keep it and say why. For `set` and an `onResponse` hook: either `set` takes what the caller sees, or the hook is named in the docs as the wrong place to unwrap, with the right one. For `peek` and `set`: either they run `onRequest`, or a hook that changes the URL or a `vary` header fails where it can be seen. For a source that never settles: a query that went over to a new source many times in a row without an answer stops, with an error that names the cause. Then one read of every default of the options table. What is under "Settled with the user" and "Also settled" is not opened again. | Fable | Each rule is changed, with its tests, or is under "Choices made in step 36" with the reason. Ask the user before a change that breaks a call that works today. |
| 37 | **Where it runs.** Firefox and WebKit in `examples/shared/playwright.config.ts`. The scripts of `examples/node` under Bun and under Deno, a job of CI for each. Coverage of `src/` with vitest, and the lines of `src/fetch.ts`, `src/cache.ts` and `src/memory.ts` that no test runs: a test for each, or a line here that says why not. | Sonnet | CI passes with them. What fails because of the browser or the runtime, and not of torioki, is in `docs/limits.md` with its cause. The coverage is written here. |
| 38 | **The docs of a stable release.** `SECURITY.md`: how to report, and what counts first (an answer that reaches another visitor). A page "Versions": what 1.0 promises, as above, what a major version is, and that a store may hold entries of an older version. A test that an entry and a hand-over with another `v` are not used. `docs/limits.md` read line by line against the code, `Retry-After` among them. The sizes of the entries in the README, from a script that CI runs. | Sonnet | The files are there, the samples compile, and the live pages show them. |
| 39 | **Real use.** Two apps of the user's, each for two weeks or longer: see "The apps of step 39" below. First the dashboard of qa-gard: `call()` of its `src/lib/api.ts` becomes a client with the `401` hook, then its pages go over to `query()`, and `poll.ts` to `refetchInterval` when step 18 has it. Then, after step 17, the admin of brace-cms: a client for each request with the visitor's token, the hand-over to the browser, `ETag`, and what a write drops. What was awkward or broke is listed here under "Found in real use", as for step 12, and is fixed or goes to step 36's list. | Sonnet moves each app and fixes what is small; a problem of design goes to Fable. | Both apps run on torioki, the list is here, and nothing on it is open. `docs/limits.md` no longer says that torioki has had little use. Ask the user before starting each app: it changes another repository. |
| 40 | **The last read, and 1.0.0.** An independent read of `dist/*.d.ts` and the docs as one: a name that does not fit the others, two options that do the same, a type that is exported and should not be, an `unknown` that could be a type, a rule that the docs and the code say differently. Then the changelog, the README, the website, the tag and the release. | Opus reads. Sonnet fixes and releases. | A list of real problems, or none, and none open. Ask the user before the release: 1.0.0 is theirs to call. |

**For step 36, found by A10 of `AUDIT-PLAN.md` (the audit of 0.11.0).** The audit said that state with
a `File` that changes twice while a request runs turns a `useQuery` off for good. It did not: `go` took
the second new object in a row as a component that makes one at each render, the error showed for one
render, the render after it had the same object, and the last file was asked for. Nothing was lost but
that render. Now the third new object in a row is the one that counts, so two changes without a render
between them show no error, and three still show it for one render and then ask
(`test/react.test.ts`). A component that makes an object at each render is still stopped, after
fewer than four requests. This counts renders, not time or answers: the rule of step 36, for a source that went over
many times in a row without an answer, should take the place of the count, since an object that changes
at the user's hand and one that changes at each render differ in that only the second never gets an
answer shown.

**For step 36, from step 21.** `set` on a shared client now runs the `onRequest` hooks on a copy of the
request, only to see whether one adds a credential (see "Found in step 21"). The rule that would be
frozen is still open: the key of `set`, `peek`, `keyOf` and `where` is that of the call before the hooks,
so a hook that changes the URL or a `vary` header still makes them miss, and a hook now runs once for a
`set` and once more for the call. Decide them together: either all four run `onRequest`, or none does and
a `set` on a shared client with such a hook needs a `scope`.

### Choices made in step 36

Decided on 2026-12-28, at 0.15.0, and released as 0.16.0. Two of the changes break a call, so the user was
asked before the commit (the table of step 36 says to), and confirmed both. Both are marked **Breaking:** in
the changelog.

The user also said on 2026-12-28: the downloads of step 37 are allowed (Firefox and WebKit of Playwright,
`@vitest/coverage-v8`), and step 39 may start after 37, 34 and 38, with the dashboard of qa-gard.

- **`set` takes what the caller sees.** `api.set` and `set` of a query write the value as a call gives
  it, after the `onResponse` hooks. The entry is marked (`byHand: true`), and `answered` in `src/fetch.ts`
  runs no `onResponse` hook on an entry with the mark: not for a call, `api.fetch`, `peek`, or the entry
  of a `set` event (`api.read`, `fetcher.answer`). An answer of the server that is stored later has no
  mark, and the hooks run on it as before. Why: with a hook that unwraps, the memory of the client and
  the query that wrote showed the wrapped body, and every other reader the unwrapped one (the finding of
  the audit, point 2 of "What is not done" in `AUDIT-PLAN.md`), and who writes a value by hand has the
  value, not the envelope. Rejected: (1) keeping the rule and naming `parseJson` as the place to unwrap.
  It costs no code, but the hook is the place that `docs/hooks.md` shows, and the memory would still
  differ from the store. (2) Running only the hooks that "look" on such an entry: nothing tells such a
  hook from one that changes the body. So a hook that logs every answer does not log one written by
  hand. (3) A second kind of entry (`v: 2`): the field is optional and an entry without it means what it
  meant, so `v: 1` stays. A store that an older torioki also reads would run the hooks on a marked
  entry there: that two versions do not share a store across 0.16.0 is for the versions page of step
  38 to say.
- **`peek`, `set`, `keyOf` and `where` run `onRequest`.** All four make the request with `prepare`, as a
  call does, so the key, the URL and the safety rule are those of the request after the hooks.
  `signedByHook` of step 21 is gone: `locate` sees the credential that a hook added. Why: the key of the
  call before the hooks could be the key of another visitor's call. A hook that sets a header named in
  `vary` only for some visitors made `set` write where a visitor without that header reads. Running the
  hooks is the side that cannot show another visitor's data. Rejected: none of them runs a hook, and a
  hook that changes the URL or a `vary` header fails where it can be seen. To see that a hook does so,
  it has to be run, and then its result may as well be used. What it costs: a hook runs where nothing is
  sent, and up to three times for a load of a query (`where`, `peek`, the call). A hook that counts
  requests is wrong now, and one that is slow is slow three times: `docs/hooks.md` and `docs/limits.md`
  say so. `api.known` and `api.forget` run no hook: they are not async, and name a call as it is
  written. They are of a client that is not shared, so nothing of another visitor is there to find.
- **A source that never stays.** In `sync` of `src/reactive.ts`, a query counts the sources it goes over
  to while it is read. The count begins again when a source is read once more after its load has ended:
  its answer or its failure was read while it was still the source. At more than 100 in a row
  (`RESTLESS`) the query stops: no source, no request, and a `TypeError` that names the cause. A hook
  shows that error for every source of a render while it is stopped, or each render would show a load
  that never comes. Why answers and not time or renders: a source that differs on every run never has
  its answer read as the same source, and that is the only thing that tells it from a search box.
  What a count alone gets wrong: a slider, or fast typing with a slow API, also goes over 100 times
  with no answer. So a stop is not for good. Each time the source is another one, the stopped query
  waits (`REST`, one second); when the wait ends it looks at the source again, and asks if it is still
  the one that was read last. A source that differs on every run is another one then too. In a hook the
  source is a value, which is the same until the next render, so a hook asks once after the wait and
  stops again at the next render; the wait is twice as long each time, until an answer is read. So a
  component with `Date.now()` in its source asks 100 times, and then once after 1, 2, 4 seconds and so
  on. Rejected: (1) a stop for good, until `refetch()`. The slider would be left with an error. (2) A
  rate (so many sources in a second): a loop that waits for each answer is no faster than a hand on a
  slider. (3) Running the source twice and comparing, as is done for objects: two runs in one
  millisecond give the same `Date.now()`.
- **The count of a hook stays.** A component that makes a new object that is not plain at each render
  is still stopped at the third render in a row, after fewer than four requests. The note of A10 says
  that the new rule should take its place. It does not: the new rule needs 100 requests to see what the
  count sees in three, and what the count gets wrong (a file picked three times in a row while the
  first is sent) costs one render with an error. The same holds for the source of a query that is run
  twice when it gives an object that was not seen before.
- **The defaults of the options table, read once against the code.** They are what the code has:
  `retry` 0, `staleTime` 0, `gcTime` 300 000, `maxBodySize` 2 000 000, `namespace` `'torioki'`, `shared`
  true outside a browser, `staleWhileRevalidate` and `staleIfError` off, and of a query `keepPrevious`
  and `refetchOnFocus` off and `max` 50. One row said less than the code does: `invalidates` is
  `'auto'`, but `false` for a `POST` that asks for the cache (the audit, A3). The row here and in
  `docs/api.md` says it now. Nothing was changed: "Settled with the user" has these.

### Found in step 37

The browser tests run in Chromium, Firefox and WebKit, and `examples/node` under Bun and under Deno, each a
job of CI. `node scripts/e2e.mjs <app> --project=chromium` runs one browser.

On the author's Windows (build 26300) Playwright's Firefox does not start: Windows answers "side-by-side
configuration is incorrect", also after a reinstall. Chromium and WebKit pass there in all four apps, and
Firefox is tested by CI only.

Coverage of `src/`, `pnpm coverage`, on 2026-12-28: 98% of statements, 96% of branches, 99% of lines. Every
line of `src/fetch.ts`, `src/cache.ts` and `src/memory.ts` runs under a test (`test/coverage.test.ts` has
those that were new). Some branches do not. `pageClient` and `useClient` of `src/sveltekit.ts` run in
`test/sveltekit-page.test.ts`, in the context of a component without a page, and in the browser test of
`examples/sveltekit`. CI fails below the thresholds in `vitest.config.ts`.

### Found in step 38

`docs/limits.md` against the code: `Retry-After` was no longer listed. One line was wrong since step 21 (an
answer of a call with headers of its own is not handed over at all), and two limits that step 21 left were
missing. Private vulnerability reporting was off for the repository; the user said to turn it on, and
`SECURITY.md` points to it. The sizes are written by `scripts/size.mjs`, and the `package` job of CI fails
when one is off by more than 5%.

### The apps of step 39

Chosen by the user on 2026-12-28, from a look at their projects that day.

| App | What it is | What it tries |
|---|---|---|
| The dashboard of qa-gard, `D:\work\qa-gard\apps\dashboard` | SvelteKit 3 in the browser only (`ssr = false`), on a Hino server. Every call goes through one file, `src/lib/api.ts`. | The parsed client in place of a `call()` written by hand, the `401` hook with a session in a cookie, queries that share an answer, asking every two seconds in about 19 places (`poll.ts`), and later the feed of a job (an `EventSource`, step 28). |
| The admin of brace-cms, `D:\work\brace-cms\apps\admin` | SvelteKit 3 with server rendering, on a Hino API that it may call in the same process. 55 files call its `api()` of `src/lib/server/api.ts`, and 35 are `load` files. | The server part: a client for each request, a bearer token and the safety rule, the `fetch` option, `ETag`, the hand-over of step 17, and a write that must leave no old answer on the screen. |

- **The order.** qa-gard first: it is one file to begin with, and it has no server rendering to wait for.
  It may start before step 18, so that what it finds can still shape a query. That it starts early was
  proposed and is not confirmed. brace-cms is a published product and is moved only after step 17.
- **What neither covers.** The user has no app in React or Next.js. `torioki/react` and `torioki/next`
  reach 1.0 with their examples, the contract and the reviews, and no real use. The typed `request()` of
  step 15 is not tried in qa-gard, which has hinojs 0.29.0 in `vendor/`, unless Hino is moved there.
- **Not chosen.** The dashboard of Kvesto takes a `fetch` option, so `api.fetch` fits with no change,
  and that tries only the lowest layer. The shop of brace-store is a demo with six files that call.
- **Not checked:** which of the apps somebody opens on most days. Real use needs that, and the user
  knows it.

### Found in real use

The dashboard of qa-gard is moved: on 2026-12-28, with torioki 0.16.1 from npm (the commit "Dashboard: call
the server through torioki" of that repository). The admin of brace-cms was moved on 2026-12-29, with torioki
0.17.0; what it found is points 6 to 10, decided at 0.18.0. The two weeks of use begin with each move. What
the move of the dashboard found, and what was decided for each, at 0.17.0:

1. **`mapError` was dropped by the calls that give data. Fixed now.** `ClientOptions` takes it, and `raw` of
   `src/client.ts` put `failureOf` in its place, so only `api.fetch` used it. The dashboard wanted one
   place that makes a failure into its `ApiError`, and called a function on `query.error` in each page.
   Fixed and not documented away: 1.0 freezes what an option means, and an option that the types take
   and the code drops would be frozen as a trap. What it means on the parsed client
   (`test/real-use.test.ts`):
   - It gets the `ToriokiError`, not what `fetch` threw: `failureOf` runs first. So one function sees all
     four kinds the same way (`http`, `network`, `timeout`, `parse`), with the `Request`.
   - What it returns is what the call rejects with, what `onError` gets (once), and so the `error` of a
     query and of an `action`, which keep what the call threw.
   - Not an abort by the caller: it is no failure, and code that tells an abort by its reason must still
     find it. Not a status that `ignoreResponseError` lets through: nothing is thrown. Not what an
     `onResponse` hook throws: as for `api.fetch` since A8 of the audit, a mistake of the app's own code
     is thrown as it is. An `onRequest` hook that throws is not looked at here: it is thrown as it is
     before the first request, as before.
   - `retry` is before it: whether a call is made again is decided by the status or by what `fetch`
     threw, and `mapError` runs once, after the last attempt.
   - `staleIfError`: the caller gets the kept answer, and `onError` gets the mapped failure.
   - One that throws: the call rejects with what it threw, and `onError` does not hear, as with
     `api.fetch`.
   - A call's own replaces the client's; they are not chained. It is an option like `timeout`, not a hook.
   - `api.fetch` is unchanged: no `ToriokiError` is made there, so it gets what `fetch` threw, an abort
     too. Rejected: making the two the same. `api.fetch` is "as `fetch`", with no status that fails, and
     a change there breaks who uses it under another client (openapi-fetch, the SDKs).
   - Rejected: a parameter of type `ToriokiError`. `ClientOptions extends FetchOptions`, and the same
     function is given what `fetch` threw by `api.fetch`; it stays `unknown`.
   - Nothing here can show another visitor's data: no key, store or memory is touched.
   It is 0.17.0 and not 0.16.2: a client with a `mapError` for `api.fetch` that also makes calls that give
   data rejects with another error than before.
2. **A write that changes answers at other paths. Documented.** A write at `/projects/1/flows/2/runs`
   changes `/projects/1` and `/groups`, which the path rule does not reach. `invalidates: ['/']` on the
   client, with `baseURL: '/api'`, drops every answer of the API at every write. `docs/invalidation.md`
   says so, and a test holds it. Nothing to add: the option of the client is the place, and tags are
   there for an app where that asks for too much.
3. **No query of several calls. Waits for 1.x.** A table that needs a list and one request for each item
   is not one query, so that page of the dashboard still loads everything again. A source that is a
   function of the app (`query(api, async () => ...)`) adds a kind of source and changes none that is
   there. It is not small: what such a query is kept under, what drops it and what a server hands over
   all need an answer, and a wrong one could keep an answer without the key of the calls it was made
   of. `docs/limits.md` lists it under "What is not there".
4. **`refetchInterval` in Svelte does not follow other state. Documented; following it waits for 1.x.**
   The function runs in `arm` of `src/reactive.ts`: after an answer or a failure, after a `set`, and when
   the page is shown again. A hook of React also runs it at each render, so there it follows state. In
   Svelte nothing runs it when a `$state` that it reads changes, and the dashboard needed an `$effect`
   that calls `refetch()`. The docs say "not yet", so that 1.x may make the Svelte entry read the
   function where reads are followed: that asks sooner in a case that today asks too late, and changes
   no option or type. Not now: it touches how the core reads a source in every entry, late before 1.0.
5. **A client is a server's in a test that runs in Node. Documented.** `shared` is true where there is no
   `window` and no `document` when the client is made, so a call with a `fetch` of its own is not cached,
   and the test of the dashboard stubbed both before it imported the module. The rule stays: it is the
   side that cannot show another visitor's data, and a way to say "this is a test" would be a way to turn
   it off on a server. `docs/server.md` has "In a test", and `docs/limits.md` points to it.

The dashboard went to 0.17.0 the same day: its client has a `mapError`, so a query's error is an error of
the app without a call by hand in the page. A server that does not answer is worded by the app, from the
`kind` of the `ToriokiError`: tried in the browser, with the trial server stopped and started again.

The admin of brace-cms, moved on 2026-12-29: its `api()` of `src/lib/server/api.ts` calls through a client
of the request, and four components of the browser (the history of an entry, the file picker, the passkeys,
the deliveries of a webhook) read the admin's own routes with `query()`. Its browser never calls the API.
What the move found, at 0.18.0 (`test/real-use.test.ts`, `test/reactive.test.ts`, `test/sveltekit.test.ts`):

6. **What a client and a query remember had no age. Fixed now.** The claim was checked in the code and
   holds: a slot of `src/memory.ts` went only when 500 newer ones pushed it out, and `remembered` of a
   query (`src/reactive.ts`) at 50, while `docs/cache.md` said that an answer is removed `gcTime` after
   it was stored. So the store had let an answer go, and `api.known` and a query still showed it: the
   file picker of the admin showed, hours later, private files whose signed links had ended. Fixed and
   not documented: it is old data that someone acts on, and the docs already said the other thing. The rule:
   - `fetcher.lifetime(options)` gives the lifetime of a call at once (the larger of `staleTime` and
     `gcTime`, as `ttlOf`), with no hook.
   - A slot of the client is not given when the call that stored it would keep it no longer (`end`), or
     the call that asks (`since` + its lifetime). Both, since two calls with another `gcTime` are one
     slot: the shorter time wins, which is the side that shows nothing old.
   - The time counts from `storedAt` of the entry, so a `304` that confirms it begins it again, as in
     the store. An answer of `hydrate()` counts from the hand-over, by the browser's clock: the
     server's time would take a page that was built ahead away at once, and the HTML has that answer.
   - What a query remembers by itself has the same age, by the lifetime of its call.
   - A reader that comes to a query after that time sees nothing old (`forgetOld`, at the first reader).
     Not an answer of the server that no call has confirmed, for the same reason as above.
   - Not changed: a query that is read all the time keeps what it shows, however old. Nothing is taken
     from a page that is open, and `refetchInterval` and `refetchOnFocus` are there for it.
     `docs/cache.md` and `docs/limits.md` say so.
   - Rejected: a timer that empties the memory. A client made for one request must leave nothing
     behind, and a check at the read is enough: what is not read is not shown. The slots still go at 500.
7. **A query shows a remembered answer while it asks, also for data that someone acts on. One part fixed
   now, the rest documented.** The diff of a version, with a button that sends only the number of the
   version, was shown from memory, and stayed beside the error when the request failed. The app gave the
   two queries `cache: false`. That is the right answer, and it was not whole: a query that is not cached
   still remembered the answers of the sources it had left (while it was read), so version 1, then 2,
   then 1 again showed the old diff of 1 at once, and kept it when the request failed. Fixed: an answer
   that is not cached is not remembered by a query at all. It has no key and no age, so nothing says
   when it is too old. With `cache: false` a source that comes back shows `initial` until the server
   answers. Documented (`docs/svelte.md` and `docs/react.md`, "Data that someone acts on"): while the
   source stays, any query keeps its data during a `refetch()` and after one that failed, so the button
   waits for `loading`, `error` and `stale`; and the server should be sent what was shown. Rejected: an
   option that empties `current` when a request fails. "The data stays" is settled, and a check of
   `error` says the same. `keepPrevious` still shows the answer before, marked `stale`: who sets it
   asked for that.
8. **`eventClient(event, { fetch })` dropped the `fetch`. Fixed now.** The same fault as `mapError` in
   point 1: the types took it and `event.fetch` took its place, so the app, which calls its API in the
   same process with a `fetch` of its own, made a `createClient` for each request by hand. Now the given
   one is used. It is safe as it is: the client is still of one request, with `shared: false` and no
   store. Rejected: taking `fetch` out of the type. The app's case is a real one. The `WeakMap` by
   `event.locals` of the app was needed for another reason, which is documented and not built: each
   `eventClient(event)` is a new client, and the events of two `load` functions are not one object, so
   torioki cannot find "the client of this request" by itself. `docs/sveltekit.md` has "One client for a
   request": make it in `handle` and keep it in `event.locals`.
9. **The HTML of a sign-in page came as a string. Documented.** A redirect that `fetch` followed, with
   the status 200, where `res.json()` had failed. It was not documented well enough: `docs/calls.md`
   had the table by content type and one line for `responseType`. It now says what this case gives, and
   that `responseType: 'json'` on the client makes it a failure of the kind `parse` with the text in
   `data`; `docs/limits.md` lists it, and a test holds both. Not changed: reading by the content type
   is the rule of the parsed client since step 5, and a client that guesses JSON breaks every API that
   answers with text.
10. **The server part saved no request in this app. Recorded.** Its `load` functions pass data on with
    `parent()`, so no two calls for the same thing ran at the same time, and its browser never calls the
    API, so the hand-over of step 17 had nothing to do. What follows: nothing in the code. The docs
    said what the server part does and not when that is nothing; `docs/sveltekit.md` says it now, so
    that such an app expects one way to write its calls and no fewer requests. `ETag` and the safety
    rule were tried by the move and found nothing.
11. **A `refetchInterval` that reads what its own query makes stops the type check. Documented.** qa-gard's
    `refetchInterval: () => (following ? 2000 : false)`, where `following` comes from the query's `current`,
    gave "implicitly has type 'any'" and the errors that follow from it. It failed on 0.18.0 too, so it came
    with the move. A return type on the function fixes it; `docs/svelte.md` says so.

Version 0.18.0 and not 0.17.1: three calls that worked give something else (an old answer is no longer
shown, a query without a cache no longer shows what it left, a `fetch` given to `eventClient` is called).

Both apps are on 0.18.0, and brace-cms 0.57.3, released on 2026-12-29, carries it. qa-gard is committed and
not pushed. brace-cms builds its client of a request with `eventClient(event, { fetch })`, and its 295
browser tests pass.

Both moved to 0.24.0 on 2026-12-29, committed and not pushed. Neither was exposed to the leak fixed in
0.22.0: qa-gard renders in the browser only, and brace-cms makes its queries in components.

Both moved to 0.30.0 on 2026-12-30 (qa-gard `cd9e9b5`, brace-cms `65f2f53`, committed and not pushed), with
no change of code. qa-gard's type check, 8 tests and build pass; it was not tried against a running server.
brace-cms passes its 295 browser tests in a copy on `C:`; on `D:` some failed, which looked like slow disk
writes and was not checked with the old version there. What the move found:

- Point 11 still holds on 0.30.0: without its return type, the `refetchInterval` of qa-gard stops the type
  check.
- brace-cms passes `cache: { vary: ['authorization'] }` to `eventClient` and could not tell from the
  changelog whether it still has to. By "A call as somebody else" of `docs/cache.md`, a call with a token of
  its own is kept apart without it. Not tested; the app keeps the line.

Still open for step 39: the two weeks of use of both apps, which begins when each runs where it is used, and
the line of `docs/limits.md` that says torioki has had little use.

### Found in the trackers

From Hino's M51 and the audit of its applications (`D:\\work\\hino\\AUDIT-APPS.md`, by Fable, 2026-12-29, torioki
0.24.1): the trackers with Next.js, Nuxt and Angular. No review found an answer of one user that reached another.

Done:

- A `request()` of Hino's typed client was never handed to the browser. Fixed in 0.24.1.
- A client of a module whose `fetch` adds the visitor's cookie gave one user the other's list. The docs say to
  use the clients of one request only. Nothing refuses the other.
- A write of one's own usually loads twice, once for its own drop and once for its event: 10 of the 29 calls
  of six writes in Nuxt and in Angular. `docs/streams.md` said it, and proposal 1 below is the way out.
- A write of a Next.js server action is unknown to the client in the browser. `docs/next.md` says it now.
- The note that a Vue query has no `current` without a `load()` after a plain call: not so in Vue, in the
  browser or rendered on a server (tried on 2026-12-29). The crash of the Nuxt task page was not tried.

- Proposal 1, a write of one's own loads once (0.25.0). The choices:
  - An id for each write, not one for the page: only that says what a given write dropped, and it is known
    again in a later event. The header is `x-torioki-write`, the option `writeId` on both sides (`origin`, as
    the audit had it, is what a URL has). In the lowest layer, so a write through `api.fetch` has it.
  - Only a request that drops carries it (no read, no `POST` that asks for the cache, no `invalidates:
    false`), and only to the origin of the client's `baseURL` or of the page: a header of our own makes a
    browser ask another origin first.
  - Whichever of the two drops comes first, the answer of the write or its event, drops all of its own, and
    the second leaves out what the first dropped: an event often comes before the answer. Both come after the
    change, if the server sends the event when the change can be read. That is asked of the server.
  - "What the first dropped" is by entry, and the store drops by tag. So the second drop names what the first
    did not cover (`uncovered` in `src/cache.ts`: the same name, or a place at or below one that was dropped
    with all below), the store drops all of that, and the `invalidate` event has `except`, the names of the
    first: a query that has one of them does not load again. The store may so lose an answer that the first
    drop brought. It is asked for at its next first read. A load that was left to stand for the second drop
    and then fails is made once more.
  - In doubt all is dropped: an id that is not known (another tab, a reload), a write that failed or ended
    with no drop, a second event of an id (a retry that the server took twice, or somebody who read the id in
    the feed and sent it again), an event more than a minute after its write, more than 100 writes. When the
    first drop fails in the store after the second was cut, the second is dropped in full then.
  - `api.invalidate(target, { writeId })` is public, since the trackers read their feed with Hino's typed
    client and not with `followChanges`.
  - Not done: `syncTabs` does not carry the ids, so another tab that hears both loads more than once.

- Proposal 3, the status of a failed call is handed over (0.25.0). The choices:
  - Only the status, under `failures` of `dehydrate()`, which stays `v: 1`: an older build does not read the
    field and asks. Not inside `answers`, where an older build would take it for an answer without data.
  - Under the rules of an answer: a call that is cached (`unkept` of `cacheInfo` says where it would be kept),
    no headers but `accept`, no `scope`, no `key`, and no `no-store` on the failure. The memory keeps the
    status and nothing else, so no body or header can get out.
  - A list of statuses that say the same when asked again: 400, 403, 404, 405, 406, 410, 414, 422, 451. A
    list and not "4xx but some": an unknown status, such as 419 or 440 of some servers, often means a session
    that ended. So a 401 still reaches `onUnauthorized` in the browser, and 408, 429 and 5xx are asked again.
    `hydrate()` takes no other status from a page.
  - The `error` of the query is made anew from the status: a `ToriokiError` with an empty `Response`, through
    the `mapError` of the call. On a server that renders with the client that fetched (Vue, Nuxt, Angular) the
    real error is replaced by it, so the HTML and the browser's first read are the same.
  - The browser reads only a failure that `hydrate()` brought, and it is fresh for as long as an answer of
    the server. What a browser was refused itself it asks for again, as before.
  - A refusal with such a status takes the place of what the client remembered of the call.
  - The status of the page is by another rule, since it goes to the visitor alone: a status of the list is
    the page's, also of a call that is not handed over; a 401 leaves the page alone; any other failure,
    also one with no answer, is 503 (the page is not whole, the browser asks again), and a status of the list
    counts before it. `status: true` in Angular (through `RESPONSE_INIT`) and in the Nuxt module
    (`setResponseStatus` at `app:rendered`), `torioki.status` in Vue. One chooser for each answer of a
    server, also with several clients. The status of a load reaches the entry by the signal of that load, not
    by the error, which `mapError` may make one object for all, or no object.
  - Found by the review: `no-store` is read from the server's answer in the caching fetch, before the
    hooks; `hydrate()` reads a status only from `failures`; and what was handed over is fresh until a
    time, not as a flag, which also mended the answers of a server (`owner.fresh`). SvelteKit and Next.js got nothing: a
    `load` and a Server Component make the call themselves and have `error()` and `notFound()`.

Open, proposals of the audit that the user has not decided (its section 2 has each with its cost):

6. `followChanges` with one stream for several pages (`linger`, `dropAtEnd`).
7. `api.send(call)` for a call as `request()` gives it.
9. `query.stop()`, for a page that deletes what it shows.
10. `torioki/next` hands what a server action dropped to the browser.
12. The size: 48 kB minified, 18 kB gzip, in each tracker. Measure what a bundler could leave out.

Over one flow of 22 steps the API answered 58 calls in the SvelteKit control without torioki, 44 with Nuxt, 65
with Angular and 72 with Next.js.

## Asked for by Hino's trackers

Asked by the user on 2026-12-29, at 0.18.0. Hino plans (its M51) the task tracker of `D:\work\hino\integrations`
with Angular, and torioki as the HTTP client of its trackers with Next.js, Nuxt and Angular. The API is one
Hino app that runs inside each framework's server, and every front end reaches it through Hino's typed client.
What that needs of torioki, read in the docs and the plan that day and not tried:

| Need of a tracker | Where it is in this plan | State |
|---|---|---|
| React with Next.js: `useQuery`, the client of a request, the hand-over | steps 19 and 20 | there |
| The typed call of Hino as the source of a query (`request()`, hinojs 0.62.0) | step 15 | there, and not yet tried in an app: the tracker is the first |
| Vue: `query` and `action` | step 22 | there, since 0.19.0 |
| Nuxt: the client of the request, the hand-over in the `payload` | step 23 | there, since 0.20.0 |
| Angular: `query` and `action` on a `signal`, the client and the hand-over on a server | step 24 | there, since 0.20.0 |
| The review of the server part of Nuxt and Angular | step 26 | not built |

So steps 22, 23, 24 and 26 no longer wait for 1.0: the user asked for them now, so that the trackers can be
built. Their order is 22, 23, 24, then 26. Step 25 (re-runes) is not needed by the trackers and stays where it
is. The text of each step is unchanged.

What the trackers add to those steps:

- **The API is in the same process.** As in the admin of brace-cms, the server part calls a Hino app with a
  `fetch` of its own, and no request leaves the process. Steps 23 and 24 take a `fetch` for the client of a
  request, as `eventClient(event, { fetch })` does since 0.18.0, and each has a test for it.
- **The source of a query is a typed call of Hino** in Vue and Angular too: the cases of
  `test/contract.ts` for `request()` run with both entries.
- **Sign-in is a cookie of better-auth.** Each entry has the test of two visitors at once who never see each
  other's data, as step 20 has for Next.js.
- **The tracker follows what others do**, through an event stream of Hino that the page reads with an
  `EventSource` of its own. A change that arrives there drops the
  answers of its project; `api.invalidate` is enough, and nothing of the streams (step 28) is needed.
- **Real use.** The user has no app in React, Vue or Angular ("The apps of step 39"). The trackers are
  examples and not apps in use, but they are the first code outside this repository on those entries, and what
  they find is listed under "Found in real use".

Decided by the user on 2026-12-29: `torioki/vue`, `torioki/nuxt` and `torioki/angular` are experimental
until the trackers have run on them. 1.0 promises every entry of a framework "that is there on that day",
and these three are not in that promise if they are built before 1.0.0: their docs and their doc comments
say so, and the page "Versions" lists them as outside it. They enter the promise in a minor version, after
the trackers, when the user says.

Decided by the user on 2026-12-29, after Hino's trackers with Nuxt and Angular ran on them: those three are no
longer experimental, and the three `torioki/re-runes/*` entries are not either. No entry is. The promise
of 1.0 covers all of them. No app has used the re-runes entries yet; that did not stand in the way.

Known, and not a fault:

- The tracker with Next.js is Server Components and server actions, so most of its calls are made on the
  server, where torioki saves a request only when two calls for the same thing run in one request (point 10
  of "Found in real use"). The tracker may show one way to write calls and few saved requests.

Not for torioki: Hino's store reaches its API through GraphQL, and its front ends with re-runes will use
Hino's GraphQL client alone. Every operation of GraphQL is a `POST` to one path, so the path says nothing
about what an answer is or what a write drops, and each query would need `cache: true` so as not to count as
a write. A cache for GraphQL is another design, and nothing here plans it.

### Found in step 22

Built on 2026-12-29 by Sonnet, released as 0.19.0.

- **Counting the readers holds, with one case that went to Fable**, as the step said it should. The readers
  are component instances and effect scopes, and where the query was made counts from its first read. A
  query and a `computed` of it that a module makes were the gap: a second component gets the value the
  computed has, the query is not read for it, and it got nothing after the first went. Fixed with Vue's
  public API: when the last counted reader goes, the query stops and triggers its version ref, and a read
  with no component and no scope in the same tick follows it again, until a change is read by nobody.
  Rejected: `dep.subs`, internal and another in Vue 3.6; never stopping a query that a module made.
  Only Vue 3.5 was run; `<KeepAlive>` and `<Suspense>` around such a computed were not tried.
- **A server waits for a query only with a client of its own** (`createTorioki`, or one made with
  `shared: false`). With a client that every visitor shares nothing is fetched and the HTML has `initial`:
  nothing of it could be handed to the browser.
- **The client of a server takes `server` options** (`baseURL`, `headers`, `fetch`), since a query is
  fetched there, with `onServerPrefetch`, and needs the visitor's cookie. The hand-over itself is by hand
  (`dehydrate()` and `hydrate()`); step 23 does it for Nuxt.
- **The server part is tried only by `test/vue.test.ts`.** `examples/vue` is a Vite app with no server
  rendering, as the step says.
- **`vue-tsc` does not run with TypeScript 7**, so `examples/vue` has TypeScript 6 of its own.

### Found in step 23

Built on 2026-12-29 by Sonnet, released as 0.20.0.

- **The module takes the client from a file of the app** (`~/torioki`, its default export), and adds a
  plugin that imports it. A module of `nuxt.config` cannot be given a client: its options are text.
- **`event.fetch` of Nitro answers a path of the own origin in the same process**, with the visitor's
  cookie set by torioki, as Nitro forwards the headers of the request. It takes the headers as a plain
  object, not as `Headers`. Another origin gets the global `fetch` and no cookie.
- **For an API that is not a server route**, the app's file exports `serverFetch`.
- **It builds with plain `tsc`**, so it is no package of its own. The plugin is in `dist/nuxt-runtime.js`,
  exported as `torioki/nuxt/runtime`, and `build.transpile` of the app takes the package in.
- **`examples/nuxt` passed the ten cases of the browser test at the first run**, among them no request
  while the page is taken over, and four visitors at once.
- **Not tried:** `useAsyncData` around a call, client-side navigation from a page of another layout, a
  deployment with a CDN, `ssr: false`, and an app that is not at the root of its origin (`app.baseURL`).

### Found in step 24

Built on 2026-12-29 by a Sonnet agent, released as 0.20.0 with step 23.

- **The maker counts, not the readers.** A signal of Angular does not say who reads it, so a query is
  followed from its first read until what made it is destroyed (`DestroyRef`). A module-level `computed`
  therefore hides nothing. The price: a query in a root service lives as long as the app, and a read in an
  event handler starts it too, unlike in Vue.
- **A query needs an injection context or `injector`**, so a module cannot make one.
- **On a server the load starts in an `effect`**, after the inputs are set, held back by `PendingTasks`; a
  source that reads another query's answer is waited for too.
- **`TransferState` keys are `torioki:n`**, in the order the clients are first given.
- **The client's own `fetch` is kept** for other origins, here and in Nuxt (`fetchOf` of the core).
- **The origin is `server.origin`, or that of `REQUEST`**, which comes from the `Host`: safe only where
  Angular checks `allowedHosts`. The docs say so.
- **The example renders with `renderApplication`**, as it has no `@angular/router`, without which
  `AngularNodeAppEngine` matches only `/`.
- **Core:** `CreateQuery` got a parameter for the options an entry adds (types only).
- **Not tried:** `AngularNodeAppEngine` with the router, `ng serve`, prerendering, `zone.js` apps (a
  `refetchInterval` may keep one from becoming stable).

### Found in step 26

The review left two problems of design. Decided on 2026-12-29 by Opus, with tests that failed first
(`test/vue.test.ts`, `test/nuxt.test.ts`, `test/angular-server.test.ts`). Released as 0.21.0.

- **Vue, Nuxt and Angular render only what is handed over.** These three render with the client that
  fetched, so a query showed in the HTML what the browser is not given: a failure, an answer that is not
  cached, one of a call with headers, a `scope` or a `key` of its own. On a server such a query now shows
  what the browser has before it has asked: `initial`, no `error`, `loading` true. After a load the query
  keeps only what `dehydrate()` gives (`handedOver` in `src/client.ts`, `PageOf` in `src/reactive.ts`).
  - Handing over more was not taken: an answer with `no-store`, or of a call that says whose it is, would
    be in the page, which is what step 21 kept out. A failure has a body that is as personal as an answer,
    and it is never cached.
  - Writing it down only was not taken: a mismatch that every `404` page has is no edge.
  - The price: on a server the `error` of a query is nothing, so the status of a page is not read from it.
    The docs say to make that call with `useClient()` or `injectClient()`. A failure that is handed over as
    a status alone, with no body, is possible later, and was left: `error.data` would differ.
  - `loading` is true on a server for every query of these entries with a source and nothing to show, also
    one that is not waited for. It was false there and true in the browser, the same mismatch.
  - A second client for the render, filled with `hydrate()` as in React, was left: the query would be made
    with one client and fetched with another, and the rules of `hydrate()` for times do not fit one render.
- **Where it runs: what the framework says, where there is one.** Angular: `PLATFORM_ID`, with the globals
  only where it names neither platform (an injector made by hand). Nuxt: `import.meta.server`, then the
  `ssrContext` of the app, then the globals. Vue has no such word before the render, so `createTorioki`
  takes `onServer`; in a `setup` Vue does know (`ssrContextKey`), and a render to a string that was taken
  for a browser throws instead of using the client of the module.
  - Where the globals say browser on a server, the core takes every client for one visitor's. So there Vue
    and Angular fetch only with a client that they made for the request; another renders `initial`.
  - **The core is not decided, and stays open.** `inBrowser()` is still `window` and `document`, for
    `shared` and for the entries of SvelteKit, React and Next.js. A server with jsdom or domino cannot be
    told from a test in jsdom, which `docs/server.md` tells an app to use, and from Electron only by
    guessing. Taking Node for a server unless the client says `shared: false` would close it and break
    those tests: a breaking change, to decide before 1.0. Until then the docs say to make the client of
    the module with `cache: { shared: true }` on such a server, where `hydrate()` and `<Hydrate>` then
    throw. SvelteKit could go by `$app/environment`, and React by a prop: not done, not tried.
    Since 0.30.0 such a server is warned about once (`serverWithPage()`), and is still taken for a browser.
- **The version:** `onServer` and the second argument of `createQuery` are new options, and what a server
  renders for a failure changed, so by the rules this is a minor version, 0.21.0, though the entries are
  experimental.
- **The small findings** of the review went into 0.20.0: no cookie for a call with `credentials: 'omit'`,
  no network call from Nuxt without `event.fetch`, `params` for a route parameter, the cookie of the
  hand-made setups in a `fetch` for the own origin, and docs that lagged behind.

### Found in step 25

Built on 2026-12-29 by a Sonnet agent, released as 0.22.0.

- **State read by the source during a render is followed** in all three, seen with a component render in
  React, Vue and Angular. `createQuery` needs no effect of its own.
- **React starts a subscriber only after the first render**, so `torioki/re-runes/react` reads once more
  after the start and says `loading` before it is followed. Vue and Angular are a line each.
- **React follows only what a component reads** from a rune file or `useFactory`. In Vue and Angular a
  query of a module is followed for ever after its first read.
- **Experimental**, as the entries of Vue and Angular under them were (until 0.26, see above): no app has used them.
- **`examples/re-runes` is a script**, not a page: a page would need three builds.
- **A query of a module keeps nothing on a server** (Fable, after the report of this step). The state of a
  query was a second memory that the rule for shared clients did not reach: one visitor's answer, written
  value or failure was read by the next, in `torioki/svelte`, `torioki/reactive` and `torioki/vue` too.
  With nobody following and a client shared between visitors, nothing is kept and each `load()` is a call
  of its own (`test/visitors.test.ts` failed first). Not taken: keeping what the shared store keeps (a
  `scope` function makes it one visitor's, and a read cannot wait for the key), a time window, and
  rejecting from `load()`. The price: no `error` there, as in step 26.
- **Left open by it:** a query that was followed on a shared client still shows what that sitting left to
  the next follower; no entry follows on a server, but a custom `createSubscriber` there could.
- **Not tried:** a real browser or hydration, a server render of Angular, Angular's builder, React
  Compiler, Next.js.

### Found in step 27

Built on 2026-12-29 by Sonnet, released as 0.22.0.

- **`followMaxAge`** reads `max-age`, `s-maxage` for a shared client, `no-cache` and `Age`. It does not
  stretch how long an answer is kept: that stays `staleTime` and `gcTime`, which the claim takes before
  the answer is there.
- **A `304`'s headers are written over the kept ones**, but not those of the message itself; a changed one
  makes the entry be written also with a `staleTime` of 0.
- **The browser store marks what was written or dropped** with a number in the database, so a claim of one
  tab loses to a drop of another. Where there is no IndexedDB it keeps nothing.
- **Tabs send names only**, never answers. A tab that hears a drop drops in the store too, which can cost
  the other tab one stored answer.
- **Signing out is `api.invalidate()`**; a visitor who never signs out leaves the store full, which the
  docs say, with `scope` as the remedy.

### Found in step 28

Built on 2026-12-29 by Sonnet, released as 0.23.0.

- **`readEvents` and `readLines` are in `torioki`**, as "What it needs from other steps" of the AI
  section asked. `id` and `retry` of an event are the last ones the server sent.
- **The helper is `followChanges` in `torioki/browser`**, not an `EventSource`: it goes through the client,
  so its headers and hooks are sent, and it can read ids that come with no data, as Hino sends them.
- **After every new connection all of `drops` is dropped.** A server may have lost the events that
  `Last-Event-ID` asks for, and nothing says so.
- **The limit of `maxBodySize`** (from the audit's plan) is in: a longer answer is handed on as it comes.
- **Open:** a tab that follows and also has `syncTabs` drops twice for one change, once from its own feed
  and once from the other tab's.
- **Not tried:** a feed through a proxy that buffers, and Firefox.

### Found in step 31

Built on 2026-12-29 by Sonnet.

- **`examples/api` mounts `examples/ai/server/chat.ts`** by building it with its own files (`rootDir` is
  `examples/`): the routes need `hinojs` with decorators, which Node does not run from TypeScript, so
  `server/test.ts` asks the built package. The routes are not in its OpenAPI description.
- **The chat does not retry**, so a busy model is a `429` of the route before the first word; the other
  routes retry.
- **`GET /api/chat/calls`** tells a test of the pages how often the model got a message and whether its
  reader left.

### Found in step 32

Built on 2026-12-29 by Fable.

- **`reduce` needs `initial`**, by two signatures; without both, `current` is the list of the parts.
- **One change for one read is a timer of 0 ms** after the parts; the end, a failure, `stop` and `reset`
  show at once.
- **A run is raced against its signal**, so a stop ends it also when `open` does nothing with the signal.
  The signal is not aborted at a natural end.
- **A stream of a module on a server keeps nothing**, and its runs are apart: no run, `stop()` or `reset()`
  ends another visitor's.
- **Vue and Angular stop with their scope or injector**, read or not. A module's stream in re-runes/vue and
  re-runes/angular runs until it ends or is stopped.
- **The route's body is `{ message }`**; the plan's sample said `{ question }`.
- **Open:** a late answer of an `open` that ignores the signal is not closed; the default list is copied at
  each part.
- **Not tried:** Nuxt's auto-import in an app, the re-runes entries on a server.
- **`run()` says how it ended** (after the review of step 35): `done`, `stopped` or `failed` with the
  error. A page adds a turn only for `done`. `error` on the object is for showing; the result decides.
- **A failure after the headers is an event, and `reduce` must read it.** Hino's `@Sse()` sends
  `event: error` with problem JSON and ends normally. torioki does not read it by itself: a provider's
  sign differs. The samples and pages throw for it.
- **The race with the signal is per part**: one promise for the whole run held memory for each part.
- **A reader left before its first part cancels the body**: a generator that has not started runs no
  `finally`.
- **Svelte's `stream` uses `onDestroy` in a `try`**, as nothing says without throwing whether a component is
  being made. A stream of a module, and of re-runes/react, ends only with its last reader.
- **Open:** on a server, `stop()` cannot end a detached run.

### Found in step 33

Built on 2026-12-29 by Sonnet.

- **In Nuxt the server did not hear that a reader left:** h3 1 gives the `Request` no signal and goes on
  reading the body. The example's API route makes a signal from the `close` of the response; the page of
  Nuxt says so.
- **What `run()` gives does not say how the run ended:** whole, stopped or replaced by a newer one. The
  pages keep what came as the answer.
- **There is no plain `svelte` app:** `torioki/svelte` is tried in the SvelteKit page.
- **re-runes has a test case, not a page;** only React ends a module's stream with its last reader.
- **Nuxt's auto-import of `stream` works** in an app.

### Found in step 35

Done on 2026-12-29: a review by Opus, and five programs written by a Sonnet agent from the packed docs.

- **The review** found no way for one user's answer to reach another. It found seven problems, all fixed
  (those of `stream` by Fable, above), and the contract of `run()`, changed before the release.
- **The programs:** all five type-checked at the first try; four passed their hidden tests. The tools of an
  agent did not keep a `private` answer: `docs/ai.md` said to give the client a `scope`, and it needs
  `cache: { shared: false }`. With that they pass.
- **Also fixed from the writer's report:** the SDK sample retried on neither side and kept every call of
  the SDK; the tool sample gave "Error 200" for a body that could not be read.

## Asked for by the audit of the apps

Built on 2026-12-29 by Opus, from section 2 of `AUDIT-APPS.md` in Hino's repository, after 0.25.0. The numbers in
brackets are the audit's.

### A call that is ready to be sent (7)

- **`api.send(call, options?)` and not an overload of `api()`:** a `Request` has a `url` too. The readers and
  `set` take the call in place of the URL, as nothing is sent there and one more name for each says nothing.
  What tells them apart at run time is that `url` is a field of the object itself: of a `Request` it is a
  getter of its class.
- **The headers and the query of `options` are joined with those of the call.** Replaced, a body that is
  text already would lose its `content-type`.
- **Left out:** the form for `raw`, `keyOf` and `where`, which no app asked for, and for the readers of a
  client that knows its API: its paths give the types already. `send` is there for it too.
- **`responseType` and `ignoreResponseError` are no options beside a call.** They give another answer than its type says.
  Overloads, as `api()` has them, would only help where the option is written out. In the call itself they are
  its maker's, who writes the type too.

### One stream for several pages (6)

- **`followChanges` can take the place of `watchProject`** and of the 46 and 49 lines around it in the Next.js
  and the Nuxt tracker, so there is no sharing for a stream of the app's own. What they do more: `watchProject`
  waits 100 ms and joins several events into one reload, while here each event drops, and a load that runs is
  ended by the next. And the page's own `changed()` is `api.subscribe`, or a `change` that calls it.
- **The stream belongs to the client, the URL and `request`;** what is dropped belongs to each call. An
  event is given to each, and what they name is one `invalidate`: with one for each, the second would take the id
  of a write that the first has used up, and drop all.
- **`linger` and the end are of each call, not of the stream:** a page that leaves while another, narrower one
  stays would else leave answers that nobody speaks of. One with the same `drops` takes over, and what the
  one before owes at the end with it.
- **A drop of everything opens the stream again.** It is what the docs say to do at signing in and out, and
  the stream was opened with the cookie of the one before. All of `drops` is dropped again when it opens, as after
  any gap, which is one load more at a sign-in; without it an app that uses `invalidate()` to refresh would
  miss what changed in between.
- **`linger` is 0 by default**, so a stop still closes at once.
- **A `204` ends it for all, and what `dropAtEnd` owes is dropped, also at the first connection:** nobody speaks of what is kept
  from then on, whether a stream was open before or not.

### A query that is stopped (9)

- **A source that turns to `null` does not do it**, also with `keepPrevious`: a source that is off shows nothing,
  because it may be a visitor who left ("The reactive layer"). So `stop()` was built.
- **It is started again by `refetch()` or `load()`, and not by another source.** On the way to the next page
  the source changes before the component goes, in Vue to an `id` that is not there, and a query that went over
  to it would ask for `/tasks/undefined`. A delete that failed needs a way back anyway.
- **It still follows which answers were dropped,** so that nothing old is shown when it starts again.

### The writes of a server action (10)

Tried in Next.js 16.5.3, in Chromium and WebKit:

- **React's `cache()` keeps nothing in an action**, so each `serverApi()` there is another client, and the
  audit's `requestApi().dropped()` would always be empty. `await headers()` gives one object for the whole
  request, so the drops are gathered by that.
- **A value that the action returns does not survive `redirect()`**, and most forms that add something use it.
  A cookie does: it comes with the answer to the action in both cases, before `pending` ends, and it is on no
  other visitor's answer. So there is a cookie and no `dropped()`.
- **A cookie for each action**, by an id. One name for all would let a second tab write over the first. It is
  not removed when it is read, as another tab may be the one that waits for it; each page remembers which it took.
- **It lives for a minute.** It was ten seconds at first. The cookie comes when the action has ended, and `pending` ends when the
  page has been rendered again. With a page that takes twelve seconds for that, the drop was lost in both browsers,
  with and without a redirect; `examples/shared/actions.spec.ts` has both. A cookie goes along with every request, and Node refuses more
  than 16 kB of headers, so from 4 kB of such cookies on an action says "everything" in one character.
- **Off by default:** Next.js renders the page again when an action sets a cookie, and a cookie is the app's to allow.
- **`pending` and not the `change` event of `cookieStore`,** which WebKit did not have.
- **Left out:** keeping what the page after a redirect has brought (it was fetched after the write). The
  drop would need the time of the server, as `hydrate` has it for each answer. It is one request more.

### A call as another account

Found in Hino's trackers with Nuxt and Angular at 0.24.1, and reproduced in `test/contract.ts`: a call with a
`cookie` of its own had the key of the client's own call, so each got the answer of the other, from the store and
from a request that ran. It was so in every client that is not shared, on a server and in a browser, and on a
shared one with a fixed `scope`.

- **Kept apart, not left out of the cache:** an app that gives the token with each call keeps its cache.
- **A `fetch` given to the call does not count.** It is how SvelteKit's `event.fetch` is given, for the same visitor; torioki
  cannot see what one adds. On a shared client it is the safety rule that keeps such an answer out.
- **What counts is what the call brings,** compared with the client's own headers and hooks before it. So a
  client whose `headers` give a token that is renewed keeps its keys. The names are those of the safety rule.
- **A hash, not the value:** a key may lie in Redis or in IndexedDB.
- **The memory of a client goes by the text of a call,** which does not say what a hook or a function added.
  Such an answer is not remembered. That was a second way for it to reach a page.
- **An empty `scope` says nothing,** nor a function that gives none: it is the scope as it was worked out that counts.

### A client of `create()` as another account

Asked for by an independent review of what was built after 0.25.0; until then the docs said that such a client shares.

- **A hash of the credential, as for a call,** and only where the credentials after its layer are not those before it. The first form
  had an id for each client, made at random, so that a renewed token kept its key. A second review took it apart: a client that a
  module makes with `headers: () => ({ cookie: visitor() })` had one id for all visitors, and one in a browser whose token changes the person
  gave one the answer of the other. The id also broke `next build` with `cacheComponents` (a random value while
  prerendering), and left entries that nobody could read again in Redis and IndexedDB. The hash has none of that, and it is one rule for
  calls and clients. A renewed token is another key now; a `scope` is the way out.
- **`credentials` alone is in the key as the word it is:** it is no secret, so it needs no SHA-256. It says whether a cookie goes along and
  not whose, so two people with one browser are kept apart by `invalidate()` alone.
- **The last layer that changed the credentials counts,** so a client that is made from such a one and changes nothing
  has the id of the one above it, and not the key of the first.
- **A `scope` or a `key` counts when it is said by that layer or a later one,** or when it is a function that takes the request:
  `api.create({ headers })` for each request, with a `scope` that reads the header, is how a server uses a store of many. One of the
  first client that takes nothing, such as `() => session.userId`, is of its account. The parameters are counted, and a wrong
  count can only miss.
- **A `fetch` of a later layer,** on a shared client, needs one from that layer or a later one: no function can read what it adds.
- **The first client's own calls have nothing in their key.** Not shared, it is one person's, and `invalidate()` ends that. A hash there would
  throw away the cache of every app at each renewed token, and could not see a cookie anyway.
- **All cases are a table in `docs/server.md`,** which `test/accounts.test.ts` reads: each combination has one row, and is tried with
  two people, in turn and at once. Two rounds had each left a door open that a table would have shown.

### A session that is renewed while a page is rendered

- **On by default.** Left out, the visitor is signed out days later and nothing says why; both trackers met it
  and wrote the same lines. What speaks against it, a cookie in a page that a cache keeps, is met by what it
  asks for: only a page that was rendered with the visitor's cookie has one, and that page is `private, no-store`.
- **Only where the cookie that was sent is the visitor's,** compared as text, and the only credential. A call with none is not
  theirs, and neither is one that led to another origin. With an `authorization` beside the cookie, an API may open a
  session for the account of that.
- **Next.js has no way:** `cookies()` is read-only in a Server Component. SvelteKit's `event.fetch` does it itself.
- **Left out:** sending the new cookie with the next calls of the same render. A browser does so, but which
  cookie a `Set-Cookie` replaces needs its `Path` and `Domain`. An API that refuses the old session at once is
  the only one that would need it.

### What a bundler could leave out (12)

Measured on 2026-12-29 by taking each part out of a copy of the source, and bundling an app that makes one
client (`createClient({ baseURL: '/api' })`) with Vite 8 and Webpack 5. Minified and gzipped; the two bundlers agree to 0.1 kB. The
user allows breaking changes for this: only their own repositories use the package.

| Part | Saves |
|---|---|
| Retries | 0.63 kB |
| Hand-over: `dehydrate`, `hydrate`, refusals | 0.63 kB |
| Ids of writes | 0.46 kB |
| Time limits | 0.40 kB |
| Signing in again (`onUnauthorized`) | 0.26 kB |
| Path parameters | 0.26 kB |
| Forms with files | 0.13 kB |
| `staleWhileRevalidate`, `staleIfError` | 0.11 kB |
| **All of these: 13.9 to 11.0 kB** | **2.9 kB** |
| Of a query: the guard for a source that never stays | 0.40 kB |
| `change` | 0.35 kB |
| `refetchInterval` and `refetchOnFocus` | 0.28 kB |
| `select` | 0.05 kB |
| **All of both, with React's provider and `useQuery`: 18.6 to 14.7 kB** | **3.9 kB** |

By module, of the client alone (14.8 kB with esbuild): `fetch` 6.6, `cache` 2.1, `memory` 1.7, `client` 1.6, `network` 1.3,
`body`, `store`, `path`, `identity`, `events` and `errors` 1.5 together. A query adds `reactive` 4.6 and `react` 0.3.

**What it says.** No part is large. The 11 kB that stay are the key, the safety rule, the shared requests, the conditional
request, the drops, and the events that a query lives on. Separate imports save at most a fifth, for an app that uses
none of it, before what joins the parts again is counted (each needs a name to be registered under, and a check with an
error for an option whose part is not there). The clients of Hino's three trackers name none of these options; their pages use
the hand-over.

**Decided on 2026-12-29: no redesign, and no shorter error texts.** The size stays what it is, and CI keeps it there:
`node scripts/size.mjs --check` fails when an app with a client has more than 15,300 bytes of torioki, or one with a client,
React's provider and `useQuery` more than 20,900. That is 3% over what they had that day (esbuild, minified and gzipped):

| | Client | With React's provider and `useQuery` |
|---|---|---|
| 0.25.0 | 14,173 | 19,523 |
| What the audit of the apps asked for | 14,781 | 20,159 |
| The fixes after the review of it | 14,869 | 20,273 |
| Those after the second and the third review | 14,963 | 20,347 |

What was turned down, only what an app can do without and that saves 0.4 kB or more:

```ts no-check
import { createClient } from 'torioki'
import { retries, timeLimits, signIn } from 'torioki/network'

const api = createClient({ baseURL: '/api', with: [retries, timeLimits] })
api('/todos', { retry: 2, timeout: 5000 }) // without `retries`, `retry` is an error of the compiler
```

- **`with`** is a list of parts, and the options of a call are those of the client and of its parts, by a type
  parameter of `Client`. A call in plain JavaScript that names an option whose part is missing throws at once.
- **What moves:** retries, time limits and signing in again, into `torioki/network`: 1.3 kB. They are one layer below the
  cache, so the part is a function around `send` and one around a `401`.
- **What stays, though it could go:** the hand-over (every entry that renders on a server needs it, and an app without one saves
  0.63 kB), the ids of writes (it decides what is dropped), path parameters (the typed client is built on them), forms, stale answers,
  and all of a query. Each saves less than its import costs to explain.
- **What it breaks:** every client that names `retry`, `timeout` or `onUnauthorized`; `Client` and `ClientOptions` get a type parameter, which every
  entry, `TypedClient` and the types of a query pass on; `requestClient`, `eventClient`, `provideTorioki` and the Nuxt module make their
  client from the options of another, and have to carry its parts.
- **Why not:** 1.3 of 18.6 kB (7%) for a second import, a type parameter through all entries, and an error that an app meets at the
  first `retry`. `torioki/reactive` is where a saving would show, and it is one state machine: a split of it would
  be a rewrite.
- **Done now:** doubled helpers are one (`touches`, `isPlain`, bytes as text).

**A package for each framework** changes none of these numbers: the package has `sideEffects: false` and an entry for each framework, so
an app's bundle has only what it imports already. It would make the download from npm smaller, and end the several copies of
`torioki` in a pnpm lockfile.

## Bound to a client, for re-runes

Asked for by the user on 2026-12-29, at 0.25.0. A rune file names the client in every call
(`query(api, () => …)`), and the user, who writes re-runes too, wants one command with torioki under it.
**Not built: this is the plan.** The part of re-runes is M64 of its `ROADMAP.md`.

```ts no-check
// api.ts
import { createClient } from 'torioki'
import { bind } from 'torioki/re-runes/react'

export const api = createClient({ baseURL: '/api' })
export const { query, action, stream, resource } = bind(api)
```

```ts no-check
// todos.rune.ts
import { $state } from '@re-runes/react'
import { action, resource } from './api'

export const filter = $state({ done: false })

// The source gives the call. There is no fetcher: torioki sends it.
export const todos = resource<Todo[]>(() => ({ url: '/todos', query: { done: filter.done } }), { initial: [] })

// The POST drops `/todos`, and `todos` hears it: no `refetch()` here.
export const add = action(async (title: string) => {
  await api.post('/todos', { title })
})
```

### What is settled

- **`bind(api)` gives four things.** `query`, `action` and `stream` are those of the entry without their first
  argument. `resource` is the `resource` of re-runes, with torioki as its fetcher and as what tells it that an
  answer is old.
- **`query(api, …)` stays.** Nothing that works today breaks, and an app with two clients binds each.
- **`resource` of re-runes stays the small built-in**, as "Settled with the user" says. It keeps its own cache by
  source value. It is not rebuilt on torioki's store: `set()`, `invalidate()` and `staleTime` mean other things
  there. `query` is still the one for `stale`, `storedAt`, `change()`, `select` and `refetchInterval`.
- **The glue lives in torioki**, in the three `src/re-runes/*.ts`, the top layer. It calls the client and
  nothing below it.
- **Other HTTP clients are re-runes' part.** Its `bindResource(client)` takes any client with
  `send(call, { signal })`, and its `fetchClient()` is the one for plain `fetch`. torioki is one client of that
  contract. Nothing here is built for axios or ky. `fetchClient` has no writes that drop a path: the user agreed
  on 2026-12-29 that a cache which hears its writes is torioki's to be.
- **The peer range of the three `@re-runes/*` packages goes to `>=0.17.0`** in step 42, agreed by the user on
  2026-12-29. It ends 0.14 to 0.16 of re-runes for these entries.
- **No client that is registered for the whole app**, and so no `query(() => '/todos')` straight from the
  entry: it would be a value of the module, which a server shares between visitors, and a typed client would
  lose the type of its paths.

### Open, and decided in step 42

- **An answer that is stored (`set` of the events).** A bound resource hears a drop. Whether it also takes an
  answer that another call or `api.set` stored for the same key. The request of the resource itself stores
  one too: a resource that asks again for each `set` would ask without end, so its own are left out, or `set`
  events are not heard at all.
- **Which options go where.** Those of the cache (`staleTime`, `tags`, `scope`, `key`, `vary`, …) go to the
  call. `initial`, `keepPrevious`, `when`, `groups`, `max`, `refetchOnFocus`, `name` and `hydrate` are the
  resource's. `staleTime` is one name for two things: here it is torioki's, and the resource's own stays `0`,
  so that one store says what is fresh.
- **A drop that nobody heard.** A resource listens only while it is read. `api.drops()` at the next reader says
  that one was missed, as a query uses it.
- **A call that cannot be a key.** A source value of a resource is plain JSON. A call with a `URL`, a `Headers`
  object or a body that is not plain is not. Either `bind` writes it as text first, or it is in
  `docs/limits.md`.
- **On a server.** The re-runes entries are for the browser, and a query of a module keeps nothing there. A
  resource has `load()`, `dehydrate()` and `hydrate`, and keeps what `load()` gave. With a client that is
  shared between visitors (`sharedBetweenVisitors`) that would be one visitor's answer kept for the next. The
  safe side is the rule: such a resource keeps nothing, and `load()` gives the answer to the one who asked.

### Steps

As before: every step ends with `pnpm test`, `pnpm typecheck` and `pnpm lint` passing, and a commit on
`main`. The model is followed by the effort.

| # | Step | Model | Done when |
|---|---|---|---|
| 41 | **`bind` for `query`, `action` and `stream`.** In `src/re-runes/react.ts`, `vue.ts` and `angular.ts`, with the types of each without the first argument: the path of a typed client still says the type of the answer, and an error of the compiler still names what a source may be. It needs nothing new of re-runes, so it comes before re-runes' M64. `docs/re-runes.md` shows it first, and `query(api, …)` after it. | Sonnet, high: the overloads of `CreateQuery` are where it goes wrong. | The cases of `test/contract.ts` pass through `bind(api)` with the three entries, in React also in `StrictMode`. Type tests: a typed client, a typed call of Hino, `initial`, `select`. A wrong path fails with the message it has today. A minor version, 0.27.0. |
| 42 | **`resource` of `bind`.** On `bindResource` of re-runes 0.17.0: `send` is the call of the client with the signal, and `follow` is `api.subscribe`, which marks the resource old for a drop whose tags are those of the call that is shown (`api.where`), with `except` read as a query reads it. Each point of "Open" above is decided, with its reason under "Choices made in step 42". The peer range of the three `@re-runes/*` packages goes to `>=0.17.0`. | Fable, high: it joins two caches, and the rule for a server is the one that must not fail. | Tests in the three frameworks: a write through the client is shown with no `refetch()`; no listener is left after the last reader, and `StrictMode` makes one; a drop that came while nobody read is seen by the next reader; a `set` makes no request without end; `when`, `begin()`, `for` and a `resourceGroup` work as in re-runes. On a server, two visitors at once never see each other's answer. A minor version, with a line that begins with **Changed:** for the peer range. |
| 43 | **The examples and the docs.** The three apps of `examples/re-runes` name the client once, in an `api.ts`, and one page of each shows a bound `resource` beside a `query`. `docs/re-runes.md`: "With resource" is rewritten, with what each of the two has that the other has not. `docs/versions.md`: `bind` is part of what 1.0 freezes. `docs/limits.md`, `docs/examples.md`, `docs/llms.txt`, the website. | Sonnet, medium. | The browser test of `examples/re-runes` passes in the three apps. The samples compile. The live pages show it. What was awkward is listed here, as for step 12. |
| 44 | **Review.** An independent read of steps 41 and 42: an answer of one visitor that a bound resource keeps for the next, a listener or a request that stays when nothing reads, a resource and a `set` that ask in turn without end, a drop that is missed between two readers, an option that reaches both the call and the resource. | Opus, high. | A list of real problems, or none. Sonnet, high, fixes each with a test that fails first. A problem of design goes back to Fable. |

The order, over both repositories: 41, then M64 of re-runes (released as 0.17.0), then 42, 43 and 44.

re-runes released its 0.16.0 and torioki its 0.26.0 for other work on 2026-12-29, after this was written, so
the versions above are the next ones: 0.17.0 of re-runes and 0.27.0 here.

### Choices made in step 42

Built on 2026-12-30, on re-runes 0.17.0, in one session by Fable at the user's word.

- **An answer that is stored is heard, for the call that is shown.** A `set` event whose key is that of the
  shown call is read (`api.read`) and written into the resource with `set(value, { for: call })`, so `api.set`,
  a query and another call reach it with no request. The resource's own requests store too: a key that it is
  asking for now is left out, so nothing goes round. Since the ports of three apps (D-2) a `set` for a call
  that is kept and not shown is heard too: it changes what is kept (`update`), and no more, so that it does
  not push out an answer that was read since.
- **What a resource asks torioki for** (D-29, D-30). `refetch()` sends with `reload`. `set()`, `update()` and
  `invalidate()` note the time for the call, for all resources of the client, and a send of it takes what
  torioki keeps only when that was stored later. `load()` takes a fresh answer, as that of a query does.
- **A drop is heard for every call that the resource has sent**, not only for the one that is shown: the tags
  of each (`api.where`) are kept, up to 200, and past that any drop counts. `old()` of re-runes marks all
  kept answers old and asks for the shown one again. So a resource with a `staleTime` of its own is right
  too. `except` is read as the memory reads it, and not while the resource shows an error.
- **Which options go where.** The call is the source value, so what belongs to the call is in it, as a query
  takes it (`query`, `headers`, `cache: { staleTime }`, `retry`). The second argument is `ResourceOptions`
  of re-runes, whole. Its `staleTime` is not refused: the docs say to leave it at `0`.
- **A drop that nobody heard.** `api.drops()` is kept when the last reader goes, and compared when the next
  comes. This found a bug in `follow` of re-runes, fixed there before 0.17.0 went out: an `invalidate()`
  as `follow` starts fetched nothing.
- **A call that cannot be a key is refused, not rewritten.** A `URL`, a `Headers` object or a function in
  a call throws where the source gives it, with re-runes' message. `for` takes the call as the source gives
  it, and a call that `bind` had rewritten would not match it. It is in `docs/re-runes.md`.
- **On a server, with a client that visitors share, nothing that the resource keeps is shown.** What
  `bind` gives there is a view of the resource: `current` is `initial`, `error` is nothing, `dehydrate()`
  gives nothing, and `load()` sends the call for the one who asked. The first build replaced `load()`
  alone, and the review (step 44) found that `set()` and `refetch()` of one visitor were then shown to the
  next: the view hides what is kept in place of stopping each way to write it. A credential of the visitor
  is in the headers of the call, so two visitors at once are two calls with two keys (0.26.0).
- **A typed client does not type a resource by its path.** The type is named, or carried by `'~data'`.
  `query` is the one for a client of OpenAPI.
- **The glue is `src/re-runes/resource.ts`**, not `src/reactive.ts`: `torioki/reactive` stays 6.7 kB, and
  the three entries are 6.9 kB.

### Built in steps 42 to 44

`resource` of `bind(api)` in the three entries, released as 0.28.0. Tests: `test/re-runes/resource.ts`, a
contract of 12 cases that each entry runs with its own state and effect; a component of React, plain and in
`StrictMode`; `test/re-runes/server.ts`, with two visitors at once. `examples/re-runes` binds the client in
an `api.ts` for each framework, with a bound resource and a query that hear one write. Not done: a resource
that knows who asked in a browser (two accounts in one tab), which `query` has by the key of the cache.

### One entry for the three frameworks

`torioki/re-runes`, 0.31.0, for a rune file that React, Vue and Angular share, such as that of Hino's trackers.
It has types and functions that throw, as `@re-runes/core/runes` has; the plugin of re-runes 0.19 rewrites
`<package>/re-runes` to `<package>/re-runes/<framework>` before anything reads the file.

- **The types of the three entries are equal**, so nothing was reconciled: `test/re-runes.test.ts` fails when one
  of them goes another way. What differs is when a query or a stream stops, and `loading` in React.
- **`@re-runes/core` is an optional peer**, for `BoundResource`. Without it pnpm gives torioki no such package,
  and with `skipLibCheck` the `resource` of `bind(api)` would be `any` and nobody told.
- `examples/re-runes` stays with an entry for each framework until re-runes 0.19 is released.

### Built in step 41

Built on 2026-12-29 by Fable, as the user asked for every step; 0.27.0.

- **`createBind(query, action, stream)` in `src/reactive.ts`** makes the `bind` of an entry, so the three
  entries have one line each and an entry that comes gets it the same way.
- **The types are written out**, as `BoundQuery`, `BoundAction` and `BoundStream`: no type of TypeScript takes
  the first argument off a function with several signatures. `BoundQuery` has those of `CreateQuery` in the
  same order.
- **A type that is named is refused for a client that knows its API**, as `query<Todo[]>(api, …)` is: those
  signatures of `CreateQuery` take a `Client`, and here their source is `never` for any other (`Named`).
- **The contract runs twice in each entry**, once through `bind(api)` (`test/re-runes/bound.ts`), in React also
  in `StrictMode`. The types are in `test/bind.test.ts`.
- **`scripts/check-samples.mjs`** writes the `api.ts` of an app beside the samples, so that a rune file that
  imports `./api.ts` is checked, and counts `const { query } = …` as a declaration.

## Open bugs after the ports (2027-01-01)

To be fixed later, as the user decided. The bugs were found by the ports of Umami (`U-n`), Chartbrew (`C-n`) and Docmost (`D-n`) to
re-runes and torioki, and by the work after them (`G-n`, named here). Each was checked against the code of
b20f476. What is fixed since is left out (D-65: a `POST` over plain http is cached). The bugs of re-runes are
in its `ROADMAP.md`, Phase 12.

In this order, and each fix starts with a test that fails for the reason given. High: a wrong or missing result
with no error. Medium: wrong for a moment, a wasted request, or a broken page in a rare case. Low: a message or a
rare case. The model is followed by the effort.

| # | Id | Severity | What | User first | Work | Review |
|---|---|---|---|---|---|---|
| 1 | G-1 | **high** | `api.set` for a page of a list that is loading again is lost when the load ends | no | Opus, high | Fable, high |
| 2 | G-2 | medium | A drop right after an `api.set` that is not awaited is lost | yes: fix or document | Opus, high | Fable, high |
| 3 | U-14, U-15, C-7 | medium | The drop that a write makes races with the app's next step | yes | Fable, high | Opus, high |
| 4 | C-19 | medium | An empty body is `undefined`, also with `responseType: 'json'` | yes: it changes what is taken | Sonnet, medium | Opus, medium |
| 5 | U-31 | medium | `useQuery`: `loading` for a fresh answer, a render with nothing, an old answer beside an error | part 4 only | Opus, high | Fable, medium |
| 6 | G-3 | low | A function as `baseURL` is still taken in four places | no | Sonnet, low | none |
| 7 | D-26 | low | `retry` of a `POST` that reads does nothing, silently | yes: warn or retry | Sonnet, medium | Opus, low |
| 8 | D-66 (rest) | low | `useQuery` cannot be emptied: what is on screen stays after a reset | yes: a new member | Sonnet, medium | Opus, medium |
| 9 | C-6 | low | A Node test needs a `window` too, and is warned | yes: with C-2 of re-runes | Sonnet, medium | Opus, medium |

### G-1: `api.set` for a page of a list that is loading again

- **What happens.** A list of `pages` is asked for again, page by page. Page 2 has been answered and page 3 is on
  its way. `api.set` for page 2 is shown at once, and when page 3 comes the list goes back to the server's answer
  for page 2, which is older than the write. It stays so until the next load. Before page 2 is asked for, and
  while it is, the result is right.
- **Reproduce.** `bind(api).pages(() => '/l?p=1', { next })` with three pages that are shown, and a `fetch` whose
  answers wait for the test. `list.refetch()`, let pages 1 and 2 answer, `await api.set('/l?p=2', written)`, let
  page 3 answer: `list.current[1]` is the server's. It was run so, in a browser environment.
- **Where.** `src/re-runes/resource.ts`. `ask` takes a call out of `asking` when that one page has its answer
  (line 446), so `keep` (345) finds no request of it and `turn` (320) changes only the list that is kept. The
  load of re-runes then ends with the pages that it has collected.
- **Direction.** Keep what was stored by hand for a page until the whole load has ended, all of whose pages have
  the same `signal`, and put it in its place then. **Risks:** the load may have ended in an error or been
  replaced; the list must not be shown for one frame with the old page; a page that `next` no longer gives; and a
  write must not outlive a drop that came after it.

### G-2: a drop right after an `api.set` that is not awaited

- **What happens.** The two have no order. `api.set(url, value); await api.invalidate(url)` shows the written
  value and asks for nothing: the drop comes first and the write is stored after it, as fresh. With
  `await api.set(...)` the server is asked, as it should be (D-68).
- **Reproduce.** A bound `resource` of `/a` that is read. Call the two without the first `await`, and wait:
  `loading` is `false` and no second request was sent. It was run so for a `resource`; for `useQuery` it is to be
  tried.
- **Where.** `set` in `src/client.ts:617` waits for `fetcher.put` before anything is stored.
- **Direction.** Have a drop wait for the writes by hand that began before it. Or say in `docs/invalidation.md`
  that `api.set` has to be awaited before a drop; today its example only shows it so. **Risks:** a drop that waits for a slow
  store comes late to the screen, and a write that never ends would hold up a sign-out. So the wait has to be for
  the same client and to end.

### U-14, U-15, C-7: the drop that a write makes by itself

- **What happens.** When a write is answered, its path is dropped before the caller gets the answer. Then
  (U-14) a `DELETE` has what it deleted asked for again, by the page that still shows it; (U-15) a drop of a tag
  after a `POST` aborts the request that the first drop has just sent, and sends it again; (C-7) a `set()` of the
  answer aborts it. The data is right in the end. All three apps send `invalidates: false` with every write.
- **Reproduce.** A component that shows `/things/1`. (a) `api.delete('/things/1')`: a `GET /things/1` follows.
  (b) With the tag `t` on the call: `await api.post('/things/1', {})`, wait until the `GET` has left, then
  `api.invalidate({ tags: ['t'] })`: two `GET`s, the first aborted. (c) `await api.post(...)`, then
  `list.set(...)`: a `GET` that is aborted. For (c) the body of the answer has to come later than its status.
- **Where.** `src/fetch.ts:1535` to 1552, `writeTags` in `src/cache.ts:423`, and the `invalidate` branch of `hear`
  in `src/reactive.ts:953`, which begins a new load whatever runs.
- **Direction.** An option of a write that patches before its drop runs (see the features below); for a `DELETE`,
  drop the lists above the path and forget the path itself; for a second drop, join a request that began after
  the write was answered. **Risks:** the last one is the dangerous one: the tag may stand for a change that the
  running request has not seen, and joining it would show an old answer as fresh. `docs/invalidation.md` has
  `stop()` of a query for the first case; a resource has none.

### C-19: an empty body with `responseType: 'json'`

- **What happens.** An empty 200, such as one that was cut off, is `undefined` and no failure. A `resource` then
  shows `undefined` in place of its `initial`, and a page that reads a list of it falls over. `docs/calls.md` has
  "an empty JSON body: `undefined`" in its table, so this is **documented**; the harm was not foreseen.
- **Reproduce.** `createClient({ responseType: 'json' })` and a `fetch` that gives `new Response('')`: `api('/a')`
  resolves with `undefined`. As the source of a `resource` with `initial: []`, `current` is `undefined`.
- **Where.** `parseAnswer` in `src/body.ts:48`, 70 and 72.
- **Direction.** With `responseType: 'json'` given by hand, an empty 200 to a `GET` is a `parse` error; a 204, a
  205 and a `HEAD` stay `undefined`. Or a resource takes its `initial` for `undefined`. **Risks:** it breaks who
  has an API that answers a write with an empty 200, so a write is left alone, and it is a **Changed** line.

### U-31: what `useQuery` shows

- **What happens.** (1) The first render beside an answer that is kept and fresh has `loading: true`, and the next
  one `false`, with no request. (2) With `keepPrevious`, after the answer of the next address came there is one
  render with nothing. (3) With `keepPrevious`, when the next address fails, the answer of the address before
  stays beside its error.
- **Reproduce.** A component that notes `current` and `loading` of each render. (1) `useQuery(api, '/a',
  { staleTime: 60_000 })`, shown, taken away and shown again. (2) and (3) `useQuery(api, url, { keepPrevious: true })`,
  from `/a` to `/b`, where `/b` answers, or gives a 500.
- **Where.** `src/reactive.ts`. (1) `snapshot`, line 1386: `following && !theirs?.fresh`, and `fresh` of
  `api.known` is not about the `staleTime` of a call. (3) `sync`, line 704, keeps the answer before, and the
  `catch` of `load` (911) leaves it. (2) was seen in one port and its cause was not looked for.
- **Direction.** (1) Count an answer as settled while it is younger than the `staleTime` of the call and was not
  dropped. (3) Let go of an answer of another source when the load fails, and say so in `docs/react.md`, which has
  "The data stays". **Risks:** (1) must agree with what `load` then does, or `loading` is `false` while a request
  runs; on a server and while hydrating the HTML has to match; (3) changes what is on screen, so the user decides.

### The smaller ones

- **G-3: a function as `baseURL`.** `createClient` refuses it, and four places make a URL or a text of it first,
  so its source goes into the path. **Reproduce:** `eventClient(event, { baseURL: (() => '/x') as never })('/a')`
  sends a request to `/()%20=%3E…/a` (run so); the others are read, not run. **Where:** `requestClient` in
  `src/next.ts:129`, `eventClient` in `src/sveltekit.ts:34`, the server options of Angular in `src/angular.ts:211`,
  and `ToriokiProvider` in `src/react.ts:91` (`String(baseURL)`). **Direction:** call `refuseFunction` of
  `src/fetch.ts:600` in each. **Risks:** none known.
- **D-26: `retry` of a `POST` that reads.** With `cache: true` and `retry: 2` a 503 is not asked for again unless
  `methods: ['POST']` is given, and nothing says so. **Reproduce:** `api.post('/search', body, { cache: true, retry: 2 })`
  against a 503: one request. **Where:** `send` in `src/network.ts:281`, which sees the method and not that the call
  is a read. **Direction:** count such a `POST` as a read, as `cache: true` says that it is, or warn once in
  development. **Risks:** a `POST` that is sent twice by mistake, so only where the call itself says that it is a
  read.
- **D-66 (rest): `useQuery` cannot be emptied.** A `resource` has `clear()`; of a query, what is on screen stays
  after a reset until the new answer comes, or for good when that is refused. **Reproduce:** show `/a`, have the
  server refuse it, `api.invalidate()`: the old data stays beside the error. **Where:** `hear` in
  `src/reactive.ts:963` keeps it on purpose. **Direction:** `clear()` of a query, or `reset: true` of
  `api.invalidate`. **Risks:** a plain drop must go on keeping the data, or every refresh flashes.
- **C-6: a Node test needs a `window` too.** With a `document` alone re-runes counts as in a browser and getby does
  not, so an action that nothing follows has no `error`; with both, `console.warn` speaks of a server, as
  `node --test` does not set `NODE_ENV`. **Reproduce:** in Node, define `document` only, and run an action against a
  403: `error` is `undefined`. **Where:** `inBrowser` and `serverWithPage` in `src/cache.ts:603` and 612.
  **Direction:** one documented switch for tests, the same for both libraries. **Risks:** on a server by mistake, a
  client would count as one visitor's and share answers; it must not work in production.

### Intended, or a documented limit

- **D-64, U-33.** The `gcTime` counts from when an answer was stored (`ttlOf`, `src/cache.ts:148`), so `api.peek`
  gives nothing for an answer that has been on screen for 5 minutes, and a second component beside it begins
  empty. `docs/limits.md` and `docs/cache.md` say it. To change it is a feature, below.
- **D-30 (rest).** A write through `family.values()` does not reach a member that the family gave up before.
  `docs/re-runes.md` says to drop the calls.
- **D-65 (rest).** Over plain http a `POST` is kept only in the memory of the page, and up to 2,000 characters of
  body (`docs/cache.md`).
- **C-10.** `set()` of a resource while it loads drops the load. That is `set()` of re-runes, and is in its plan.
- **U-1, U-2, U-3, U-12 (rest).** These are missing options and no faults: see the features.

**Done in 0.33.0 (2027-01-02):** G-1, G-2, G-3, C-6, C-7 with U-14 and U-15 (the option `update` of a write), C-19,
D-26, D-66 (`clear()` of a query) and U-31. Not reproduced: part 2 of U-31, one empty render after the next answer.

## Features that the ports asked for (2027-01-01, done in 0.33.0)

From the same ports, in order of worth. Already built, and left out: `pages`, `run(input, { throw: true })`,
`refetchOnReconnect`, a cached `POST` over plain http, `forgetDropped` and tags that are lists. What belongs to
re-runes is in its `ROADMAP.md`, Phase 13. The user decides on each before it is built.

| # | Ids | Feature | Work | Review |
|---|---|---|---|---|
| 1 | D-37, D-49, U-27 | A call that waits while offline, and writes in order | design Fable, xhigh; build Opus, high | Fable, high |
| 2 | U-32, U-33, D-48, D-64 | A request that may outlive its reader, and a keep time from the last reader | design Fable, high; build Opus, high | Fable, high |
| 3 | C-7, U-14, U-15, U-17 | Writes that patch without a race, and `reset()` of an action | design Fable, high; build Opus, high | Opus, high |
| 4 | D-32, D-4, U-11 | `usePages` beside `useQuery` | Opus, high | Fable, medium |
| 5 | D-6, U-20 | A fetcher of several calls that hears drops by tag | Opus, high | Opus, high |
| 6 | U-12 | `refetchInterval` for a bound `resource` | Sonnet, high | Opus, medium |
| 7 | U-1, U-2, U-3 | A base by the call, the browser's cache mode, how a query is written | Sonnet, medium | Opus, medium |

1. **Offline and in order. It needs a design of its own first.** A call that starts offline fails at once.
   **Without it:** one app left the two writes that save while the user types on TanStack Query, and another held
   requests in its own `fetch`. **Proposed:** `offline: 'wait'` for a call or an action, and `order: key`, so that
   writes with the same key are sent one after another. **Risks:** `navigator.onLine` may be wrong; a write that
   waits may be sent after the user has changed, so signing out has to drop what waits; a write that was sent and
   whose answer was lost may be sent twice (see `idempotencyKey`); a failure in an ordered line has to say what
   happens to those behind it; a page that is closed loses what waits, unless it is stored, which is out of scope.
2. **A request that may outlive its reader.** A request is aborted when its last reader leaves, so a page that is
   left early and opened again asks twice. And the keep time does not count from the last reader. **Without it:** one
   app wrote a second, small cache above this one, which then needed fixes of its own. **Proposed:** an option of a
   query and of `bind` to let a request end, and an answer that something shows is not let go of. **Risks:** an
   answer for a user who has left must not be stored; memory; a shared client on a server must keep nothing longer
   than today; the time in a store that tabs share.
3. **Writes that patch.** An option such as `api.post(url, body, { update: (answer) => … })` that runs before the
   drop, so that what was patched is not asked for again, and `reset()` of an action, which has `run`, `pending` and
   `error` today (`src/reactive.ts:1560`). **Without it:** all three apps turned the default drop off and named what
   is old with each write, and one remembered which error the user had put away. **Risks:** a patch that throws, one
   for a call that nobody keeps, two writes at once, and an event of the same write from the server (`writeId`).
   It is the answer to C-7 above, so the two are designed together.
4. **`usePages`.** `useQuery` takes its call from the render; a list that grows does not, and `keepPrevious` does not
   reach from one member of a `keyed` family to another. **Without it:** a hook that keeps the list of the key
   before. **Proposed:** `usePages(api, call, { next, keepPrevious })` in the entry of React. **Risks:** it is
   `pages` of re-runes written again without it; see first whether `useFactory` with deps, in the plan of re-runes,
   makes it needless.
5. **A fetcher that hears drops.** A read that is made of several calls needs a fetcher of its own, which no write
   reaches. **Without it:** one resource for each call, or a listener that the app wrote. **Proposed:** the tags that
   the answer depends on, given with the fetcher. **Risks:** a tag that is forgotten is an old answer with no error,
   and the calls inside are cached too, so a drop must reach both.
6. **`refetchInterval` of a bound `resource`.** Only `query` has it. **Without it:** a timer that first aborted each
   slow request, and then asked once for each reader. **Risks:** as for `query`: a hidden page, one request for
   several readers, an answer slower than the interval. Built here or in `resource` of re-runes, and not in both.
7. **Small ones of the client.**
   - `baseURL` by the call (U-1). Today a hook has to build another `Request`, body and all. A function of the path
     is refused on purpose, so this would take that back. **Risk:** the key and the tags are made of the URL, so
     they have to be made after it.
   - The cache mode of the browser apart from the one of getby (U-2): `cache: 'no-cache'` of the client makes each
     `staleTime` void. Today `fetch: (input, init) => fetch(input, { ...init, cache: 'no-cache' })` does it; to
     write that in `docs/cache.md` may be enough.
   - How a query is written (U-3), for an API that wants `a=1,2` and not `a=1&a=2` (`src/fetch.ts:662`). **Risk:** the
     key of a call is made of it, so a server and a browser have to write it the same way.
   - An empty body that is refused is C-19 above.

**Done in 0.33.0 (2027-01-02):**

1. `offline: 'wait'`, `order` and `api.cancelWaiting()`, which drops what waits, as at sign-out. A failed call does
   not stop its line.
2. `finish: true` of a query, and of `bind` for a bound `resource`. The keep time from the last reader is part of it,
   in the memory of the page and not in the store.
3. `update` of a write, and `reset()` of an action.
4. **Not built, not needed:** `keyed`, `pages` and `useKeepPrevious` of re-runes 0.22 do it. `docs/re-runes.md` has the
   recipe and `test/re-runes/react/feed.ts` the test.
5. A fetcher of the bound `resource`, with `tags`. It hears also what the calls inside have read.
6. `refetchInterval` is that of re-runes 0.22. getby sees to it that it asks the server.
7. `baseURL` was an option of a call already: now in the docs, with a test. The mode of the browser's cache is in
   `docs/cache.md`. `writeQuery` is new.

**Not to add:**

- **`api.update(url, change)`.** Few callers, and its use hid a fault (D-64): nothing is changed where nothing is
  kept. A recipe in `docs/coming-from.md` is enough: `peek`, then `set`, or a drop of that call.
- **`followKeys`,** the helper of a port that hears drops by key. Feature 5 is the general form.
- **A bridge to TanStack Query.** It is code of a migration, and goes with it.
