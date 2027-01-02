# getby

An HTTP client built on `fetch`, with a cache inside it, for the browser and the server. The npm package is
`getby.js` and the repository is `pavlovt/getby`; everywhere else the name is getby. It was torioki until 0.32.0, and
`PLAN.md` and the old changelog entries still say so.

This file has what a new session gets wrong without it. The design and its reasons are in `PLAN.md`: read the
section named below before you change that part, and do not copy it here.

## Commands

- `pnpm test`, `pnpm typecheck` and `pnpm lint` pass before every commit. `pnpm format` fixes the style.
- `pnpm typecheck` also compiles every `ts` sample of `README.md` and `docs/` (`scripts/check-samples.mjs`). A
  sample marked `ts wrong` has to fail, and one marked `ts no-check` is left out.
- One file: `pnpm exec vitest run test/cache.test.ts`. `pnpm coverage` fails below the thresholds in
  `vitest.config.ts`, and CI runs it.
- `pnpm e2e` builds the library and runs every example app in three browsers. One app in one browser:
  `node scripts/e2e.mjs sveltekit --project=chromium`. Playwright's Firefox does not start on this Windows
  machine from a session of the Claude app, so only CI tests it: the browsers are in the app's private copy of
  `%LOCALAPPDATA%`, where Windows does not find the DLLs beside `firefox.exe` (`spawn UNKNOWN`). It starts with
  the browsers in a folder outside AppData, named by `PLAYWRIGHT_BROWSERS_PATH`.
- `node scripts/floors.mjs react --dir=C:/work/ai` runs the tests of an entry with the lowest version of its peer
  range, in a copy that it deletes. With no name it runs all seven (the six frameworks and `re-runes`), as the `floors` job of CI does.
- After a change of the size of an entry: `node scripts/size.mjs` writes the table in the README. CI fails when
  a size is off by more than 5%.
- `docs/llms.txt` is committed, and a test fails when it is not what `pnpm llms` writes.

## Rules that must hold

- **One visitor's answer never reaches another.** This is the worst thing getby can do. Where a rule is
  silent, take the side that cannot give a wrong answer or another visitor's: a miss, a new request, nothing
  stored. The safety rule is in `PLAN.md`, "The caching fetch, step by step".
- **Three layers, and each calls only the one below:** a query (`src/reactive.ts` and the framework entries),
  the parsed client (`src/client.ts`), the caching fetch (`src/fetch.ts`). The cache is in the lowest, so a
  library that takes a `fetch`, such as Hino's typed client, gets it too.
- **`src/` uses nothing of Node** and has no dependencies. It runs in a browser and on Cloudflare Workers. A
  framework is an optional peer dependency behind its own subpath.
- **The store has the shape of Hino's `CacheStore`**, so Hino's stores work as they are (`test/hino/`). A drop
  is by tag, never by a search of keys, and a pattern is a path, not a glob.
- **Every framework entry passes `test/contract.ts`.** A new entry is added there first.
- **What 1.0 will freeze** is in `docs/versions.md`: the exports and their defaults, the rules of the cache,
  and the format of an entry and of `dehydrate()` (both `v: 1`). Every framework entry is part of it.
- Before 1.0 a change that breaks a call is a minor version, with a changelog line that begins with
  **Breaking:** or **Changed:**. Ask the user before one. The release of 1.0.0 is the user's to call.

## Decisions that look like mistakes

Each was chosen on purpose. Do not "fix" one. The reasons are in `PLAN.md`.

- No retries by default (`retry: 0`), although ofetch retries once.
- `api.post(url, body, options)`, as in axios, not `{ body }`.
- The cache is on with `staleTime: 0`: a plain call still goes to the network every time.
- `gcTime` counts from when an answer was stored, not from its last use: Redis only knows a lifetime from
  the write.
- There is no `getby/hino` adapter, and no option to add names of credential headers: `scope` is that
  option.
- `peek`, `set`, `keyOf` and `where` run the `onRequest` hooks, so one hook may run three times for one load.
- `api.set` writes what a caller sees, and no `onResponse` hook runs on an entry written by hand (`byHand`).
- `vary` and `tags` of the client, of `create()` and of a call are joined. No layer can take a name out.
- A `Response` made from the cache has an empty `url`: the platform does not let it be set.

What is under "Settled with the user" and "Also settled" in `PLAN.md` is not opened again.

## Where to read

- `PLAN.md` (1,800 lines, do not read it whole): "The caching fetch, step by step", "What may be stored" and
  "Tags and dropping" for `src/fetch.ts` and `src/cache.ts`; "The reactive layer" for `src/reactive.ts`;
  the "Choices made ..." and "Found in ..." sections for why a rule is as it is; "To 1.0" for what is left.
- `AUDIT-PLAN.md`: what the audit of 0.11.0 found and what was done about each point.
- `docs/limits.md`: what does not work, with the cause. Keep it true when a limit goes or a new one is found.

## Documentation and releases

- A change of `docs/` or the README also goes to the website: `pnpm website D:/work/pavlovt.github.io`, then
  commit and push that repository. Run it before the tag, not after: it fails on things that CI does not check
  (a code fence in a language that `langs` of `scripts/website.mjs` does not have, a link that leads nowhere).
  A new page is added by hand to the `sitemap.xml` of the site.
- `docs/examples.md` links the examples at the tag of the version, so a new example needs a release.
- A release is the version in `package.json`, its section in `CHANGELOG.md`, the tag `vX.Y.Z` and a GitHub
  release. The release publishes to npm at once, with no approval step (`.github/workflows/publish.yml`).
