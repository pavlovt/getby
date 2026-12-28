# Audit of `torioki` (v0.11.0)

**Date:** 2026-12-28
**Version:** `v0.11.0`

Overall, the codebase is unusually clean, well-factored, and well-tested (539 passing tests, 102 type-checked doc samples, zero runtime dependencies, zero `pnpm audit` advisories, and pinned GitHub Actions). Below are the concrete bugs, security issues, documentation mismatches, and improvement opportunities found during a full audit of `src/`, `bin/`, `scripts/`, `docs/`, `examples/`, and `.github/workflows/`.

---

## 1. Security Issues

### High: Protocol-relative URL (`//host`) SSRF / origin escape & cross-origin credential leakage
- **Where:** [`resolveUrl` in `src/fetch.ts`](../src/fetch.ts#L409-L424), exposed live in [`examples/workers/src/worker.ts`](../examples/workers/src/worker.ts#L13-L15)
- **What happens:**
  ```ts no-check
  if (input.startsWith('//')) return new URL(input, root)
  ```
  If a client has `baseURL: 'https://api.example.com'` and receives an input beginning with `//` (for example `new URL(request.url).pathname` for `https://worker.example.com//attacker.com/x`, which evaluates to `'//attacker.com/x'`), `resolveUrl` resolves it to `https://attacker.com/x`.
  - In [`examples/workers/src/worker.ts`](../examples/workers/src/worker.ts#L13-L15), this turns the Worker into an **open SSRF proxy**.
  - Furthermore, client-default `headers` (including `authorization`, `cookie`, and API keys) are unconditionally attached to requests made to other origins (both via `//host` and explicit `https://other.example.com/...` URLs), leaking credentials cross-origin.
- **Suggestion:** Do not treat `//...` as protocol-relative when joining against `baseURL` (treat it as a path or reject it), and either strip credential headers when the resolved origin differs from `baseURL`'s origin or document the cross-origin credential risk prominently in [`docs/calls.md`](calls.md) and [`docs/server.md`](server.md).

### Medium: Prototype pollution / dropped route in `groupPaths()` for `__proto__`
- **Where:** [`shape` in `src/openapi.ts`](../src/openapi.ts#L101-L107)
- **What happens:** While `level.below` uses a `Map`, `shape()` writes onto a plain `{}` object via `group[name] = shape(below)`. An OpenAPI path with a `__proto__` segment (e.g. `/api/__proto__/foo`) invokes `Object.prototype.__proto__` instead of creating an own property—mutating the returned object's prototype and silently dropping the path from `Object.entries()` and `pathsSource()`.
- **Suggestion:** Use `Object.defineProperty(group, name, { value: shape(below), enumerable: true, configurable: true, writable: true })` or `Object.create(null)`.

### Medium: Per-call `cache.vary` replaces (rather than merges) client `cache.vary`
- **Where:** [`resolve` in `src/fetch.ts`](../src/fetch.ts#L380-L384)
- **What happens:** Object cache options overwrite earlier layers field-by-field. If a client sets `cache: { vary: ['accept-language'] }` (or a tenant header) and a single call sets `cache: { vary: ['accept'] }`, `'accept-language'` is silently dropped from the cache key—causing cross-variant cache poisoning. The same replacement occurs for `cache.tags`.
- **Suggestion:** Union/merge `vary` (and `tags`) across client and call layers.

### Medium: Server caching safety-rule gaps & memory exhaustion vector
- **Custom auth headers:** [`CREDENTIALS` in `src/cache.ts`](../src/cache.ts#L273-L285) only detects 6 header names (`authorization`, `cookie`, `proxy-authorization`, `x-api-key`, `api-key`, `x-goog-api-key`). Headers like `x-auth-token`, `x-session-id`, or `x-access-token` are cached without `scope`. Also, [`locate` in `src/fetch.ts`](../src/fetch.ts#L633-L642) bypasses credential checks whenever `cache.key` is provided, and trusts a module-level `createClient({ fetch: customFetch })` on a server when no explicit `store` is passed (`family.own === true`) even if `customFetch` injects credentials. Both should be documented explicitly in [`docs/server.md`](server.md).
- **`304 Not Modified` ignores server `Cache-Control`:** In [`src/fetch.ts`](../src/fetch.ts#L760-L767), if a `304` response carries `Cache-Control: no-store` or `Cache-Control: private` (or updated headers), those headers are discarded and the previous entry is re-stored with a refreshed `storedAt`.
- **Unbounded body buffering before `maxBodySize` check:** [`storable` in `src/cache.ts`](../src/cache.ts#L183-L184) checks `Content-Length`, which is absent for chunked responses and reflects compressed size for gzip/brotli. [`start` in `src/fetch.ts`](../src/fetch.ts#L777) then buffers the full decoded body via `await response.text()` before checking `text.length <= family.maxBodySize`, allowing a large or compressed upstream response to spike memory before being rejected from cache.
- **SSR dehydration XSS guidance:** [`docs/react.md`](react.md#L245) advises *"Put `answers` in the page as JSON"* without warning that embedding raw `JSON.stringify(answers)` in an inline `<script>` tag is vulnerable to `</script>` XSS if any API field contains untrusted text. Document escaping `<` (`\u003c`) or using `<script type="application/json">`.

---

## 2. Bugs & Edge Cases

### High: `timeout` leaks a live `setTimeout` + `AbortController` on every completed request
- **Where:** [`once` and `send` in `src/network.ts`](../src/network.ts#L80-L150)
- **What happens:** `clearTimeout(timer)` is only called in `catch` and for streaming content types (`STREAMS`). For every normal JSON/text/binary response—and even for retryable error responses whose bodies are cancelled in `send()`—the timer and `AbortController` closure stay alive until `timeout` ms elapses. On a server with `timeout: 30_000` handling high traffic, thousands of dead timers accumulate in memory.
- **Also:** `timeout` is not validated (`timeout: 0`, negative values, `NaN`, or values `> 2_147_483_647` that overflow 32-bit timers fire immediately).
- **Suggestion:** Clear the timer once the body is consumed or cancelled (e.g., for `HEAD`/`204`/`205`, on retry cancel in `send()`, and after body consumption in `fetch.ts`/`client.ts`), and validate `timeout` is a positive finite number capped to `MAX_TTL` / `2_147_483_647`.

### High: Stale memory slots are not evicted when both `WeakRef`s have been garbage-collected
- **Where:** [`catchUp` in `src/memory.ts`](../src/memory.ts#L160)
- **What happens:**
  ```ts no-check
  old = slot.key === change.key && !(slot.entry && slot.entry.deref() === change.entry.deref())
  ```
  If GC has collected both `slot.entry` and `change.entry`, both `.deref()` calls return `undefined`. Then `undefined === undefined` evaluates to `true`, so `old` becomes `false` and the stale slot is **not** evicted.
- **Suggestion:**
  ```ts no-check
  const current = slot.entry?.deref()
  old = slot.key === change.key && !(current !== undefined && current === change.entry.deref())
  ```

### High: Changing or disabling `refetchInterval` in React `useQuery` does not cancel or reschedule the active timer
- **Where:** [`go` in `src/reactive.ts`](../src/reactive.ts#L950-L976)
- **What happens:** Because `refetchInterval` is not part of `sharedOf(opts)`, changing it keeps `name === id`, so `sync()` returns early without clearing `timer`. Line 975 only calls `arm()` when `timer === undefined`. Thus:
  - Disabling polling (`refetchInterval: undefined` / `0`) leaves the existing timer armed to fire one more unwanted request.
  - Shortening the interval (e.g. `60_000` → `1_000`) still waits the full old interval.
- **Also:** In [`arm` in `src/reactive.ts`](../src/reactive.ts#L455-L472), returning `Infinity` or a value `> 2_147_483_647` overflows `setTimeout` and triggers a tight infinite fetch loop, and an exception thrown by a `refetchInterval` callback inside `load()`'s `finally` block causes an unhandled rejection.

### Medium-High: False positive in React `useQuery` unstable-source detection
- **Where:** [`go` in `src/reactive.ts`](../src/reactive.ts#L956-L972)
- **What happens:** When a component stores a non-plain object (`File`, `Blob`, `AbortSignal`, class instance) in state and the user legitimately changes it twice (`file1` → `file2` → `file3`), `shape === lastShape` matches on both renders, setting `verdict = true` and permanently disabling the query with `TypeError(UNSTABLE)` until another field changes.

### Medium: Cached (reading) `POST` unexpectedly invalidates parent paths when caching is disabled or bypassed
- **Where:** [`run` and `fetchIt` in `src/fetch.ts`](../src/fetch.ts#L790) and [L911](../src/fetch.ts#L911)
- **What happens:** `if (!answer.kept && !isRead(method) && answer.response.ok && drops !== false)` uses `answer.kept` to decide whether a `POST` is a read or a write. If a reading `POST` (`cache: true` or `cache: { staleTime: 30_000 }`) is not cached because `api.cache.enabled = false`, missing `scope` on a server, or no `crypto.subtle` on HTTP, `answer.kept` is `false`—so it unexpectedly invalidates its path and parent path.
- **Suggestion:** Skip auto-invalidation when `resolved.cache.explicit` is `true` (unless `options.invalidates` was explicitly specified).

### Medium: `api.set` / `query.set` diverge between `memory` and store when an unwrapping `onResponse` hook is used
- **Where:** [`set` in `src/client.ts`](../src/client.ts#L269-L278) and [`put` in `src/reactive.ts`](../src/reactive.ts#L778-L797)
- **What happens:** [`docs/limits.md`](limits.md#L8) documents that `api.set` / `query.set` take the raw wrapped body before `onResponse`. However, `client.ts` passes that raw `value` straight into `memory.take()`, and `reactive.ts` displays it directly via `show()`, whereas `peek()` and sibling queries via `hear()` run `api.read()` (which runs `onResponse` and unwraps it). As a result, `api.known()`, newly mounted queries, and the calling query see the **wrapped** shape while `api.peek()` and sibling queries see the **unwrapped** shape.

### Medium: `onResponse` hook errors bypass `onError` and `mapError`; `staleIfError` also bypasses `onError`
- **Where:** [`fetchIt` in `src/fetch.ts`](../src/fetch.ts#L895-L933), [`raw` in `src/client.ts`](../src/client.ts#L213), and [`run` in `src/fetch.ts`](../src/fetch.ts#L854)
- **What happens:**
  - `answered()` (which runs `onResponse`) executes outside the `try/catch` in `fetchIt()` and before the `try/catch` in `client.ts`. If an `onResponse` hook throws, `onError` hooks are never notified.
  - When `staleIfError` rescues a failed request, `onError` is never notified (inconsistent with `staleWhileRevalidate` at [`src/fetch.ts`](../src/fetch.ts#L817), which calls `report(outcome.error)`).

### Medium: Unnecessary and uncancelled `Response.clone()` streams on `401` with `onUnauthorized`
- **Where:** [`start`, `run`, `fetchIt` in `src/fetch.ts`](../src/fetch.ts#L774), [L848](../src/fetch.ts#L848), [L900](../src/fetch.ts#L900)
- **What happens:**
  - `start()` creates `spare = response.clone()` on every `401` even with zero waiters, and `outcome.spare` itself is never cancelled even after waiters clone from it.
  - `fetchIt()` calls `refused.clone()` eagerly before `renew()` checks if a renewal is already in flight or already completed, leaving an unread tee'd stream branch for every waiting caller. In Node/undici, unread tee branches buffer the response body in memory.
- **Suggestion:** Create `refused.clone()` lazily inside the `signIn` callback only when it actually executes, and avoid cloning into `spare` unless waiters exist (or cancel `spare` once the flight settles).

### Medium: `304 Not Modified` with default `staleTime: 0` never refreshes `gcTime` TTL and discards updated headers
- **Where:** [`start` in `src/fetch.ts`](../src/fetch.ts#L760-L767)
- **What happens:** When `staleTime` is `0` (default), `changes` is `false`, so `end(undefined)` is called and the store entry's TTL (`gcTime`, 5 minutes) is never extended. Even an actively revalidated entry expires after 5 minutes, losing its `ETag` and forcing a full `200`. Updated headers sent on the `304` (`ETag`, `Last-Modified`, `Cache-Control`, etc.) are also discarded.

### Medium: Corrupted entries in a shared store can crash `entryResponse()` instead of counting as a cache miss
- **Where:** [`parseEntry` in `src/cache.ts`](../src/cache.ts#L107-L123) and [`run` in `src/fetch.ts`](../src/fetch.ts#L796)
- **What happens:** `parseEntry` does not validate that `status` is a valid HTTP status (`200–599`, finite integer), that `statusText` is a string, or that `headers` contains valid `[string, string]` tuples. A corrupted entry in Redis passes `parseEntry` and later throws `RangeError`/`TypeError` inside `new Response()` outside `read()`'s `try/catch`.

### Medium: `memory` / `query` `known()` ignores `cache: false` / `'no-store'` / `'reload'` and `parseJson` / `onResponse`
- **Where:** [`APART` in `src/memory.ts`](../src/memory.ts#L53-L71) and [`recall` in `src/reactive.ts`](../src/reactive.ts#L485-L505)
- **What happens:**
  - Because `cache` is in `APART`, a query with `{ url: '/todos', cache: false }` (or `'no-store'` / `'reload'`) still recalls cached/hydrated data from `memory`—and if hydrated, treats it as `settled()` and skips fetching.
  - Because `parseJson` and `onResponse` are in `APART`, two calls to the same URL with different `parseJson` revivers or per-call `onResponse` transforms collide in `memory`.

### Low–Medium: Additional edge cases
- **`sameData` breaks structural sharing for `Date`s (and cycles stack-overflow):** [`docs/calls.md`](calls.md#L96-L101) recommends a `parseJson` reviver that produces `Date` instances, but [`sameData` in `src/identity.ts`](../src/identity.ts#L40-L55) returns `false` for equal `Date` objects (`!isPlain(a)`), causing unnecessary re-renders on refetch. Neither `identityOf` nor `sameData` guards against circular objects.
- **Optional `multipart/form-data` fields rejected in `TypedClient`:** In [`Form<T>` in `src/typed.ts`](../src/typed.ts#L45-L53), `T[K] extends string` is `false` for optional fields (`avatar?: string` → `string | undefined`), so optional file upload fields do not accept `Blob`/`File`.
- **`TypedClient` restricts `peek`, `set`, `known`, `query`, and `useQuery` to `GET` paths:** Cached `POST` endpoints declared in OpenAPI cannot be used with these methods without casting ([`src/typed.ts`](../src/typed.ts#L222-L238), [`src/reactive.ts`](../src/reactive.ts#L108)).
- **`torioki paths` CLI & OpenAPI codegen edge cases:**
  - [`quote` in `src/openapi.ts`](../src/openapi.ts#L118) does not escape `\r`, `\u2028`, or `\u2029`.
  - [`pathsSource` in `src/openapi.ts`](../src/openapi.ts#L133) allows JS reserved keywords as `--name` (e.g. `--name class` emits `export const class = ...`).
  - [`pathsIn` in `src/openapi.ts`](../src/openapi.ts#L144) replaces `/\\n/g` before `/\\(.)/g`, misparsing paths containing literal `\\n`.
  - [`parse` in `src/command.ts`](../src/command.ts#L55) ignores `inline` on `--check` (`--check=false` still enables `--check`), lacks `--` separator and `--version`, and [`load` in `src/command.ts`](../src/command.ts#L102) accepts `"paths": []` (since `typeof [] === 'object'`).
- **`eventClient` drops string `RequestCache` modes:** In [`src/sveltekit.ts`](../src/sveltekit.ts#L34), `eventClient(event, { cache: 'no-store' })` silently drops `'no-store'`.
- **`forRequest()` drops client-level `namespace` and `maxBodySize`:** In [`src/client.ts`](../src/client.ts#L332-L337), SSR per-request clients created by `<ToriokiProvider>` and `pageClient()` reset `namespace` to `'torioki'` and `maxBodySize` to `2_000_000`.
- **`query.set()` ignores `false` from `api.set()`:** In [`src/reactive.ts`](../src/reactive.ts#L778-L797), if `api.set()` returns `false` (uncacheable call), `query.set()` still updates local `data`, diverging from the store and sibling queries.
- **`hydrate()` lacks per-item validation & `<Hydrate>` mutates during render:** [`hydrate` in `src/memory.ts`](../src/memory.ts#L224) throws `TypeError` on a malformed entry inside `data.answers`. [`Hydrate` in `src/react.ts`](../src/react.ts#L124-L147) mutates client memory and fires `onHydrate` during render (worth noting for React concurrent transitions, and passing a fresh object literal for `data` re-hydrates on every render).
- **`memoryStore` edge cases:** In [`src/store.ts`](../src/store.ts#L47-L55), calling `set()` with `ttl <= 0` still inserts an expired entry and can evict a live LRU entry; `deleteTags` uses `tags.includes()` inside nested loops instead of a `Set`.

---

## 3. Documentation Issues

| Location | Issue |
|---|---|
| [`docs/limits.md`](limits.md#L26) | Claims *"Reading `Cache-Control: max-age` or `Retry-After`"* is **not there**, contradicting [`docs/errors.md`](errors.md#L66) and `src/network.ts` (`Retry-After` and `retry-after-ms` shipped in v0.3.0). |
| [`docs/limits.md`](limits.md#L24) | Still lists **SvelteKit** under *"What is not there"* (`torioki/sveltekit` shipped in v0.9.0; [`README.md`](../README.md#L253) was updated, `docs/limits.md` was not). |
| [`README.md`](../README.md#L251) | Still says *"A client shared between requests [on Cloudflare Workers] has not been tried"*, contradicting [`docs/limits.md`](limits.md#L11) and [`examples/workers`](../examples/workers/src/worker.ts). |
| [`docs/api.md`](api.md#L41) | `api.known()` return shape omits `storedAt` (added in v0.10.0). |
| [`docs/api.md`](api.md#L55) | `retry` option table omits `maxRetryAfter` and `idempotencyKey`. |
| [`docs/api.md`](api.md#L13) | Omits exported OpenAPI types (`TypedClient`, `DataOf`, `BodyOf`, `QueryOf`, `ParamsOf`, `PathsOf`, `Params`), `pathsIn` under `torioki/openapi`, and `TypedSource` under `torioki/reactive`. |
| [`docs/cache.md`](cache.md#L37-L50) | `CacheOptions` table omits `mode` (`RequestCache`), even though [`docs/ai.md`](ai.md#L25) uses it. |
| [`docs/calls.md`](calls.md#L113) | Says *"A query of Svelte takes a bad status as a failure"*—outdated since v0.11.0 added React `useQuery()`. |
| [`docs/openapi.md`](openapi.md#L67) | *"In a query"* section only mentions `query()` (Svelte) and omits `useQuery()` (React). |
| [`docs/coming-from.md`](coming-from.md#L51-L56) | Still says *"There is no provider"* (without noting React SSR's `<ToriokiProvider>`) and that server rendering is *"carried by hand for now"* (outdated for `torioki/sveltekit` and `torioki/react`). |
| [`docs/hooks.md`](hooks.md#L32-L38) | The `onResponse` unwrapping snippet crashes on `204`/`HEAD` (`await response.json()`) and overwrites original `status` (e.g. `201` → `200`) and headers by returning bare `Response.json(data)`. |
| [`docs/react.md`](react.md#L50) & [`docs/svelte.md`](svelte.md#L49) | Describing `stale` as *"past its `staleTime`"* implies it flips reactively as wall-clock time elapses; in reality it reflects staleness at read, invalidation, or `keepPrevious` time. |

---

## 4. Missing Features, Tooling & Architecture Improvements

1. **Retry backoff jitter ([`src/network.ts`](../src/network.ts#L49)):** Default backoff (`Math.min(1000 * 2 ** attempt, 30_000)`) is deterministic with zero jitter. Under a backend outage, synchronized retries across clients can cause thundering-herd spikes. Adding full/equal jitter (or making it opt-in/default) improves resilience.
2. **Retry observability:** Hooks (`onRequest` / `onError`) do not receive the retry `attempt` number or an `onRetry` hook, making it hard to log or instrument retries.
3. **`staleIfError` for `5xx` responses:** RFC 5861 `stale-if-error` covers `500/502/503/504` as well as network failures. Currently [`src/fetch.ts`](../src/fetch.ts#L854) only rescues thrown network/timeout errors (documented, but often unexpected). Supporting `staleIfError: true | { statuses?: number[] }` would cover the common production outage case.
4. **Clean `dist/` before build ([`package.json`](../package.json#L67)):** `pnpm build` runs `tsc -p tsconfig.build.json` without removing `dist/` first, so deleted/renamed files can linger and be published in `npm pack`.
5. **Expand CI package smoke test ([`.github/workflows/ci.yml`](../.github/workflows/ci.yml#L57-L69)):** The `package` job only imports `torioki` and `torioki/svelte` from the tarball. Adding checks for `torioki/react`, `torioki/sveltekit`, `torioki/openapi`, `torioki/reactive`, and the `torioki paths --help` CLI binary would catch subpath/bin packaging regressions before release.
6. **Lint `bin/` and `scripts/` ([`biome.json`](../biome.json#L3-L20)):** `bin/torioki.mjs` and `scripts/*.mjs` are currently excluded from `biome check .`.
7. **Avoid exporting internal helper types on `torioki/reactive`:** [`Held`, `InitialOf`, and `SourceOf` in `src/reactive.ts`](../src/reactive.ts#L118-L144) are exported only so `src/react.ts` can import them, leaking undocumented internal types into the public `torioki/reactive` subpath. Moving shared internal types to a non-exported module keeps the public API surface clean.
8. **Bundle/package size polish ([`tsconfig.build.json`](../tsconfig.build.json)):** `inlineSources: true` makes `dist/*.js.map` ~2.5× larger than the JS output (e.g., `typed.js` is 44 B while `typed.js.map` is 10 KB for a type-only file). Consider whether shipping inline source maps is intended, and consider adding a `SECURITY.md` given the library's explicit server-caching security guarantees.
