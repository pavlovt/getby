# torioki: audit plan (v0.11.0)

Written on 2026-12-28, after a read of [`AUDIT.md`](AUDIT.md) (the audit by Gemini, then in `docs/`) against the
code at `6eacfee`. Every finding was looked up in `src/`, and compared with the choices that
[`PLAN.md`](PLAN.md) records. This file says what is fixed, in which order, by which model, and what is
left out and why.

## Status

Done on 2026-12-28: A1 to A18 are in 0.12.0, A19 is in 0.13.0. The independent read (A17) found no way for
an answer to reach another visitor, and five problems that are fixed with tests in "Fixes after the
independent read". One row below is wrong: for A15, a `<script type="application/json">` needs `<` escaped
too, and the docs say so.

## How the audit holds up

Most of it is right. Of its findings, ten are left out or need no code, six wait for a later step, and
the rest become the 19 tasks below. What the audit gets wrong is mostly the level:

| Finding | The audit says | After reading the code |
|---|---|---|
| `//host` joins another origin | High | High, where a URL comes from a visitor, as in `examples/workers`. Real. |
| A timer for every finished request | High | Medium. It is kept on purpose (the limit covers reading the body), it is `unref`ed, and it lives for `timeout` ms at most. Still worth clearing. |
| A slot of the memory after both `WeakRef`s are gone | High | Low to medium. It needs both entries collected and no read of the memory in between. The fix is one line. |
| `refetchInterval` that changes in React | High | Low to medium: one request too many, or one that is late. The loop with `Infinity` in the same finding is the worse half. |
| A source of `useQuery` taken as unstable | Medium to high, "permanently" | Low, and probably for one render only: the next render with the same object clears it (`name === lastName` in `go`). To be shown by a test. |
| `__proto__` in `groupPaths()` | Medium, "prototype pollution" | Low. `Object.prototype` is not touched: one path is lost. The fix of the audit is not enough: the file that is written would say `__proto__: {...}`, which sets the prototype again. |
| `vary` of a call replaces the client's | Medium | Medium. Real. "Poisoning" is a strong word for it: a caller gets the answer of another language, not of another user. |

Four findings meet something that is written down already:

- `api.set` and an `onResponse` hook that unwraps: step 36 of `PLAN.md` decides it. Done in 0.16.0: `set` takes what the caller sees.
- `SECURITY.md` and `docs/limits.md` read against the code: step 38.
- `staleIfError` for a `500`: "Choices made in step 4" says it is for a request that fails, not for a status.
- A body read before `maxBodySize` is checked: the same list says "was read already, so it is given from memory".

## The rules of every task

- A fix begins with a test that fails. If the test cannot be made to fail, the finding goes under
  "Not reproduced" at the end of this file, with what was tried, and the code stays.
- Every task ends with `pnpm test`, `pnpm typecheck` and `pnpm lint` passing, a line in `CHANGELOG.md`,
  and a commit on `main`. A change that breaks a call that works today begins its line with **Breaking:**.
- A task that changes a rule of the cache adds it to `PLAN.md`, under "Choices made after the audit".
- **Model and effort.** The chat runs on Sonnet. A task marked Fable or Opus runs as a subagent of that
  model. Effort is the reasoning effort of that session or subagent: low, medium or high.

## The tasks

### 1. Safety

| # | Task | Model, effort | Done when |
|---|---|---|---|
| A1 | **`//` is a path.** `resolveUrl` in `src/fetch.ts` drops the line that reads `//host/x` as another host: it is joined to the base as any path, with or without a `baseURL` (as ofetch does). Who wants another host writes the scheme. `docs/calls.md` says that a URL with a scheme gets the headers of the client, and `docs/server.md` that a URL from a visitor is never given to a client as it is. | Sonnet, medium | Tests for `//host`, `///host`, `/\host` and the `pathname` of `https://w.example//attacker.com/x`: each stays on the base's host. `examples/workers` has a test with that last URL. **Breaking.** |
| A2 | **`vary` and `tags` are joined, not replaced.** In `resolve` of `src/fetch.ts`, the lists of the client, of `create()` and of the call are one list without repeats. The same in `cacheOf` of `src/reactive.ts`, between the options of a query and the `cache` of its source. A longer `vary` can only miss, never give a wrong answer. | Fable, medium | A client with `vary: ['accept-language']` and a call with `vary: ['accept']` has both in its key. A tag of the client is dropped for a call with tags of its own. `docs/cache.md` and `PLAN.md` say it. **Breaking:** such calls get other keys. |
| A3 | **A reading `POST` that is not kept drops nothing.** Step 8 of `fetchIt` takes `!answer.kept` for a write. A `POST` whose call asks for the cache (`resolved.cache.explicit`) is a read also when it could not be kept: the switch is off, no `scope` on a server, no SHA-256. It drops only what `invalidates` names. | Sonnet, medium | With `api.cache.enabled = false`, `api.post('/todos/search', body, { cache: true })` sends no `invalidate` event, and a plain `api.post('/todos', body)` still does. |
| A4 | **What a `304` does.** (1) A `304` with `Cache-Control: no-store`, or with `private` or `set-cookie` on a shared client, gives the kept answer once and removes the entry. (2) With a `staleTime` of 0 the entry is written again when more than half of its lifetime is over, so that an answer that is confirmed again and again keeps its `ETag`. Not on every `304`: that would be a write to Redis for each. | Fable, medium | A test for each. An entry that is asked for every minute outlives its `gcTime`. |
| A5 | **The safety rule, small things.** `CREDENTIALS` in `src/cache.ts` gets `x-auth-token`, `x-access-token` and `x-session-token`. No option to add names: `scope` is that option. `parseEntry` also wants a whole `status` from 200 to 599, a `statusText` that is text, and `headers` that are pairs of text; anything else is a miss. `docs/server.md` says that the list of headers cannot be complete, that a `key` lifts the rule as a `scope` does, and when a `fetch` that was given is trusted. | Sonnet, low | A test for each header, and for an entry with `status: 99` that counts as a miss and does not throw. |

### 2. Bugs

| # | Task | Model, effort | Done when |
|---|---|---|---|
| A6 | **The time limit.** The timer of `once` in `src/network.ts` ends when the body has been read or let go: on a retry in `send`, after `response.text()` and each `cancel()` in `src/fetch.ts`, and after `parseAnswer` in `src/client.ts`. It still covers reading the body. A `Response` that `api.fetch` hands to the caller keeps its timer, as today. `timeout` must be a number above 0 and at most 2 147 483 647, or the call throws a `TypeError` that names it. | Fable, medium | With fake timers, no timer is left after a call that gave JSON, after one that was retried, and after a `HEAD`. A slow body still ends with a `TimeoutError`. |
| A7 | **A slot whose entry is gone.** In `catchUp` of `src/memory.ts`, a slot whose `WeakRef` gives nothing counts as old: nothing shows that it is the entry of the change. | Sonnet, medium | A test with a `WeakRef` that is made to give nothing (a stub of the global): the slot is removed. |
| A8 | **Errors that nobody hears.** An `onResponse` hook that throws: `fetchIt` and `peek` tell the `onError` hooks, and the error is thrown as the hook made it, not through `mapError`. An answer that `staleIfError` gives in place of a failure: the failure goes to `onError`, as it does behind `staleWhileRevalidate`. | Sonnet, medium | A test for each, and one that an error is told once, not twice. |
| A9 | **`refetchInterval`.** In `src/reactive.ts`: `go` starts the wait again when the options of a render give another interval than the one that is waited for, and ends it when they give none. A time that is not finite or is above 2 147 483 647 is no interval. A function that throws is no interval, and its error goes to `console.error`. | Sonnet, high | In `test/react.test.ts`: from 60 s to 1 s asks after 1 s; from 1 s to none asks nothing more. `Infinity` asks once. The contract of both frameworks passes. |
| A10 | **A source that is taken as unstable.** First the test: state that holds a `File`, changed twice while a request runs. Expected: the error shows for one render and goes. If so, `suspect` needs three objects in a row, not two, and the test says that nothing is lost. If it stays off, as the audit says, that is the bug to fix. Either way the result goes to step 36 of `PLAN.md`, which decides the rule for a source that never settles. **Found:** as expected, not as the audit says. The error showed for one render and went, and the last file was asked for. `suspect` now counts, and the third new object in a row turns the query off; three changes in a row still show the error for one render. The note is below the table of step 36. | Fable, medium | The test is there, and what was found is written here. |
| A11 | **Copies of a `401`.** `fetchIt` makes the copy for `onUnauthorized` only when the hook runs, and lets it go when the hook has not read it. `start` makes `spare` only for a request that others wait for, and lets it go when they have taken theirs. An unread copy holds its connection in Node until it is collected. | Fable, medium | `test/sign-in.test.ts`: after ten calls that got a `401` together, every body was read or cancelled. |
| A12 | **Small fixes, the core.** `eventClient` keeps a `cache` that is a string, as `{ mode }`. `forRequest` gives the `namespace` and `maxBodySize` of the first client to the client of the request. `sameData` takes two `Date`s of one time as the same. `Form<T>` in `src/typed.ts` takes a `Blob` for an optional field. `memoryStore().set` with a lifetime of 0 or less stores nothing. `hydrate()` skips an answer that is not `{ name, url }` text. `api.known()` gives nothing for a call with `cache: false` or `'no-store'`. | Sonnet, medium | A test for each of the seven. |
| A13 | **Small fixes, `torioki paths`.** A segment `__proto__` gets a `_`, as `$` does, so that no object and no written file has that name. `quote` writes `\r`, U+2028 and U+2029 as escapes. `pathsIn` reads the escapes in one pass. A reserved word is refused as `--name`. `--check=...` is refused. `"paths": []` is not a document. | Sonnet, low | A test for each. The file written for `/api/__proto__/x` has the path, and `pathsIn` finds it. |
| A14 | **The default wait before a retry varies.** `backoff` in `src/network.ts` gives between half and the whole of what it gives today, by chance. A `delay` that the caller sets, and what `Retry-After` asks, stay exact. `docs/errors.md` says it. | Sonnet, low | Tests with `Math.random` stubbed at 0 and near 1. **Changed.** |

### 3. Docs and tools

| # | Task | Model, effort | Done when |
|---|---|---|---|
| A15 | **The docs.** The twelve rows of section 3 of the audit. `docs/react.md` and `docs/server-rendering.md`: `answers` in a `<script>` needs `<` written as `\u003c`, or a `<script type="application/json">`. The hook of `docs/hooks.md` keeps the status and the headers, and leaves a `204` alone. `docs/limits.md`: a text answer of a cached call is read whole before its size is known, so a large download wants `cache: false`; functions in a source (`parseJson`, a hook) do not tell two queries apart. `docs/react.md`: the `data` of `<Hydrate>` is one object, not a new one at each render. Then `pnpm website D:/work/pavlovt.github.io`, and that repository is pushed. | Sonnet, low | The samples compile, and the live pages show the changes. |
| A16 | **Tools.** `pnpm build` removes `dist/` first. The `package` job of CI imports every entry (`torioki/react`, `/sveltekit`, `/openapi`, `/reactive`) and runs `torioki paths --help`. `biome.json` takes in `bin/` and `scripts/`. `Held`, `InitialOf` and `SourceOf` move from `src/reactive.ts` to a file that no entry exports. `docs/audit.md` moves out of `docs/`: `files` in `package.json` packs `docs/*.md`, so the next release would carry it. | Sonnet, low | CI passes. `npm pack --dry-run` lists no audit and no file of an older build. **Changed:** the three types. |

### 4. The read, and the release

| # | Task | Model, effort | Done when |
|---|---|---|---|
| A17 | **An independent read** of the changes of A1 to A14, as one diff, with the tests. It looks for an answer that could reach another visitor, a rule that the docs and the code now say differently, and a fix that only moved the bug. If step 21 of `PLAN.md` has not run, this read is a part of it. | Opus, high | A list of real problems, or none. Sonnet fixes what is small; a problem of design goes to Fable. |
| A18 | **0.12.0.** A minor version: A1 and A2 break, before 1.0. The website is written before the tag. | Sonnet, low | The tag, the release and the package on npm. |

### 5. One thing that is new

| # | Task | Model, effort | Done when |
|---|---|---|---|
| A19 | **`onRetry`.** A field of the `retry` options, not a hook of the client: `onRetry({ attempt, request, response, error, delay })` runs before each wait. It only looks, and what it throws goes to `console.error`. It answers the audit's wish to see retries, without giving `onRequest` and `onError` a second meaning. It adds and changes nothing, so it can also wait for 1.x. | Sonnet, medium | Tests, `docs/errors.md`, `docs/api.md`. A minor version of its own. |

## What is not done, and why

1. **Taking credential headers off a call to another origin** (the second half of the `//host` finding).
   No list of names can be complete: the same audit shows that `CREDENTIALS` misses `x-auth-token`. A rule
   that takes off some headers and leaves others gives a guarantee that does not hold. It also breaks an
   API on two hosts (`api.` and `files.`) with one token, with a `401` that is hard to trace. The URL with
   a scheme is written by the app. The case that nobody wrote, `//host` from a visitor's path, is closed by
   A1, and A1 says the rule in the docs.
2. **`api.set` and `query.set` with a hook that unwraps, as a fix on its own.** The finding is right: the
   memory and the query that wrote show the wrapped body, and the others the unwrapped one. But the cause
   is the rule itself (`set` takes the body from before the hook), and step 36 of `PLAN.md` decides that
   rule. A patch now would be thrown away then. Recommended for step 36: `set` takes what the caller sees,
   and an entry written by hand is marked, so that the hook is not run on it.
3. **`query.set()` that stops when `api.set()` gives false.** It is meant as it is. A query shows what it
   writes while it is read, also when the call cannot be kept (the switch is off, a server without a
   `scope`): `change()` has to show the new value at once there too. `forgetUncached` then drops it with
   the last reader, so nothing reaches another visitor.
4. **`parseJson` and `onResponse` of a call as a part of what the memory knows a call by.** Two functions
   cannot be compared, and a source makes new ones at each run, so counting them would make every render
   another query. This is under "Choices made in step 16". A15 puts a line in `docs/limits.md`.
5. **`<Hydrate>` that does not write during a render.** The queries below it read the answers at their
   first render, on the server too, where no effect runs. A `WeakSet` makes a second render of the same
   data change nothing. An effect would be too late for the HTML. A15 adds the line about one `data` object.
6. **Guards against objects that contain themselves, in `identityOf` and `sameData`.** Parsed JSON has no
   such object, and a body that has one fails in `JSON.stringify` first, with a clear error. The guard
   would cost on every comparison.
7. **A `Set` in `deleteTags` of `memoryStore`.** The lists have three to eight tags. Making a `Set` for
   each call costs more than `includes` on such a list, and nothing was measured.
8. **`--` and `--version` in the command.** There is one command with one document. A file that begins
   with `-` is written `./-x.json`. A version in the command is one more place that repeats the version.
9. **Source maps without their sources** (`inlineSources`). The maps are not in the bundle of an app. They
   make "go to source" work in an editor without `src/` in the package. Only the download grows.
10. **A code change for `cache.key` and the safety rule.** That a `key` lifts the rule is what
    `docs/server.md` says already ("without a `scope` or a `key`"). A5 adds a sentence, no code.

## What waits, and where

| What | Where | Why not now |
|---|---|---|
| `staleIfError` for `500`, `502`, `503`, `504` | 1.x, as `staleIfError: { statuses }` | "Choices made in step 4" says no. The wish is fair: an API that answers `503` is the usual outage. But a status that is not stored removes what is kept today, and the rule is each caller's own, so it is a change of the core, and it adds only. The scope of 1.0 is confirmed. |
| A body that is read only up to `maxBodySize` | Step 28 (streams) | It needs a body that is read in parts and handed back when it is too large, which is the work of that step. A15 says the limit in the docs. |
| The headers of a `304` written into the entry | Step 27 (`Cache-Control`) | The two belong together: which headers of a `304` count is the question of that step. A4 does the part that is about safety. |
| `peek`, `set`, `known`, `query` and `useQuery` of a typed client for a cached `POST` | 1.x | Types only, and it adds. Today: a cast, or the call without the type. |
| `api.set` with a hook that unwraps | Step 36, done in 0.16.0 | See point 2 above, and "Choices made in step 36" of `PLAN.md`. |
| `SECURITY.md` | Step 38 | It is there already. It may come earlier: this audit is public. |

## Every finding, and where it went

| Section of the audit | Finding | Goes to |
|---|---|---|
| 1 | `//host` | A1 |
| 1 | Headers to another origin | Not done (1), docs in A1 |
| 1 | `__proto__` | A13 |
| 1 | `vary` and `tags` | A2 |
| 1 | Header names of the safety rule, `key`, a `fetch` that was given | A5, not done (10) |
| 1 | `304` and `Cache-Control` | A4, the headers wait |
| 1 | Body read before the size check | Waits, docs in A15 |
| 1 | `answers` in a `<script>` | A15 |
| 2 | Timer of `timeout`, and its value | A6 |
| 2 | `WeakRef`s in `catchUp` | A7 |
| 2 | `refetchInterval`, `Infinity`, a function that throws | A9 |
| 2 | Unstable source | A10 |
| 2 | Reading `POST` drops | A3 |
| 2 | `set` and an unwrapping hook | Step 36, done in 0.16.0 |
| 2 | `onResponse` errors, `staleIfError` and `onError` | A8 |
| 2 | Copies of a `401` | A11 |
| 2 | `304` and the lifetime | A4 |
| 2 | Entries that are not valid | A5 |
| 2 | `known()` and `cache: false` | A12 |
| 2 | `known()` and `parseJson`, `onResponse` | Not done (4) |
| 2 | `sameData` and `Date` | A12 |
| 2 | Objects that contain themselves | Not done (6) |
| 2 | Optional fields of a form | A12 |
| 2 | Typed `peek`, `set`, `query` for `POST` | Waits |
| 2 | `quote`, `--name`, `pathsIn`, `--check=`, `"paths": []` | A13 |
| 2 | `--` and `--version` | Not done (8) |
| 2 | `eventClient` and a string | A12 |
| 2 | `forRequest`, `namespace`, `maxBodySize` | A12 |
| 2 | `query.set()` and false | Not done (3) |
| 2 | `hydrate()` and a bad answer | A12 |
| 2 | `<Hydrate>` in a render | Not done (5), docs in A15 |
| 2 | `memoryStore`: a lifetime of 0 | A12 |
| 2 | `memoryStore`: `Set` in `deleteTags` | Not done (7) |
| 3 | The twelve rows | A15 |
| 4.1 | Jitter | A14 |
| 4.2 | Retries that can be seen | A19 |
| 4.3 | `staleIfError` for `5xx` | Waits |
| 4.4 | Clean `dist/` | A16 |
| 4.5 | CI tries every entry | A16 |
| 4.6 | Lint `bin/` and `scripts/` | A16 |
| 4.7 | Types that should not be exported | A16 |
| 4.8 | `inlineSources` | Not done (9) |
| 4.8 | `SECURITY.md` | Step 38 |

## Not reproduced

- A13, a lone segment `__proto__` in `groupPaths()`: it is named `proto` (the underscores are no part of a
  name), and nothing is lost. The path was lost only beside a segment `proto`, where the second keeps its own
  text. That case is fixed and tested.
