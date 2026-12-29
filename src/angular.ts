/**
 * torioki in Angular: `query`, `action` and `stream` on signals, `provideTorioki` and `injectClient`, and for
 * an app that a server renders a client for each request, whose answers go to the browser in
 * `TransferState`.
 *
 * Experimental: not part of the promise of 1.0, so it may change in a minor version.
 */
import {
  assertInInjectionContext,
  DestroyRef,
  type EnvironmentProviders,
  effect,
  InjectionToken,
  Injector,
  inject,
  makeEnvironmentProviders,
  makeStateKey,
  PendingTasks,
  PLATFORM_ID,
  provideEnvironmentInitializer,
  REQUEST,
  RESPONSE_INIT,
  signal,
  TransferState,
  untracked,
} from '@angular/core'
import { inBrowser } from './cache.js'
import {
  type Client,
  type ClientOptions,
  fetchOf,
  forRequest,
  onRefused,
  type Refused,
  sharedBetweenVisitors,
  statusOfPage,
  type TypedClient,
} from './client.js'
import { identityOf } from './identity.js'
import type { Dehydrated } from './memory.js'
import {
  type Action,
  type CreateQuery as CoreCreateQuery,
  type CreateStream as CoreCreateStream,
  type CreateSubscriber,
  createAction,
  createQuery,
  createStream,
  type QuerySource,
  type Stream,
} from './reactive.js'
import { PRIVATE, renewedBy } from './renewed.js'

export type {
  Action,
  NewValue,
  OpenStream,
  Query,
  QueryCall,
  QueryOptions,
  QuerySource,
  SelectOptions,
  Stream,
  StreamOptions,
  StreamResult,
  TypedSource,
} from './reactive.js'

type AnyClient = Client | TypedClient<any>

/** Where a `query`, an `action` or a `stream` is made, when that is not an injection context. Experimental. */
export interface InjectorOption {
  /**
   * The injector whose life the query has, and whose client it uses. Without it the call has to be
   * in an injection context: a field initializer or a constructor of a component or a service.
   */
  injector?: Injector | undefined
}

/** The type of `query` in Angular: that of every entry, with the `injector` option. Experimental. */
export type CreateQuery = CoreCreateQuery<InjectorOption>

/** The type of `action` in Angular: `action(api, (title: string) => api.post('/todos', { title }))`. Experimental. */
export type CreateAction = <A extends Client | TypedClient<any>, Input = void, Out = unknown>(
  api: A,
  write: (input: Input, api: A) => Out | PromiseLike<Out>,
  options?: InjectorOption,
) => Action<Input, Out>

/** The type of `stream` in Angular: that of every entry, with the `injector` option. Experimental. */
export type CreateStream = CoreCreateStream<InjectorOption>

/** What the client of a server gets besides the options of the app's client. Experimental. */
export interface ToriokiServerOptions extends ClientOptions {
  /**
   * The address at which this server reaches the site itself, such as `http://localhost:4000`. A
   * path is resolved against it, and the visitor's cookie goes to it and nowhere else. By default
   * the origin of the request, which Angular checks against its `allowedHosts`.
   */
  origin?: string | URL
  /**
   * How the calls to the site's own origin are made, such as `(request) => api.fetch(request)` of
   * an API in the same process. It is given the request with the visitor's cookie. For that origin
   * it takes the place of the client's own `fetch`; other origins keep the client's.
   */
  fetch?: ClientOptions['fetch']
}

/** The options of `provideTorioki({ client: api })`. Experimental. */
export interface ToriokiOptions<C extends Client | TypedClient<any> = Client> {
  /** The client of the app, such as a module exports. */
  client: C
  /**
   * On a server only, for the client of one request. Given again for the same client, as in the
   * config of the server, it replaces what was given before.
   */
  server?: ToriokiServerOptions | undefined
  /**
   * On a server, the answer of the page has the status of a query that was refused: a status that
   * is handed to the browser, such as `404`, as it is, and `503` for any other failure but a
   * `401`. It needs the `RESPONSE_INIT` of Angular's server, which `@angular/ssr`
   * provides.
   */
  status?: boolean | undefined
  /**
   * On a server, a cookie that the API sets for the visitor while the page is rendered, such as of
   * a session that it renews, is on the answer of the page, which is then `private, no-store`. Only
   * of a call to the site's own origin with the visitor's own cookie. `true` by default. It needs
   * `RESPONSE_INIT`, as `status` does.
   */
  cookies?: boolean | undefined
}

/** Puts cookies on the answer of the page. Angular makes it when the app is stable. */
function pass(response: ResponseInit, cookies: readonly string[]): void {
  if (cookies.length === 0) return
  const headers = new Headers(response.headers)
  for (const cookie of cookies) headers.append('set-cookie', cookie)
  headers.set('cache-control', PRIVATE)
  response.headers = headers
}

/** For each answer of the server, what chooses its status: one, also where the app has several clients. */
const choosers = new WeakMap<object, Refused>()

/** What the providers give: the default client, and for each client that was given, its own. */
interface Provided {
  client: AnyClient
  of: Map<AnyClient, AnyClient>
}

const GIVEN = new InjectionToken<ToriokiOptions<any>[]>('torioki.given')
const PROVIDED = new InjectionToken<Provided>('torioki.client')
/** Numbers the clients of one app, which makes them in the same order on a server and in a browser. */
const COUNT = new InjectionToken<{ next: number }>('torioki.count', {
  providedIn: 'root',
  factory: () => ({ next: 0 }),
})

/**
 * On a server a path has no page to be resolved against. A page that is built ahead has no request:
 * `server.origin` says where it reaches the site, or a `server.fetch` answers its paths.
 */
const NOWHERE = 'http://torioki.invalid'

/**
 * Whether the app of `injector` is rendered on a server: what Angular says of its platform, and not
 * what the globals look like, as a server may define `window` and `document`. Where Angular says
 * neither, as in an injector made by hand, a server is where one of the two is not there.
 */
function onServerOf(injector: Injector): boolean {
  const platform: unknown = injector.get(PLATFORM_ID, null)
  return platform === 'server' || (platform !== 'browser' && !inBrowser())
}

/** The clients that the providers made for one request. */
const ours = new WeakSet<AnyClient>()

/**
 * Whether a server may fetch with `client` for one visitor. Not with one that every visitor shares.
 * Where the server defines `window` and `document`, the core takes every client for a browser's, so
 * only one that the providers made is known to be of this request.
 */
const ofVisitor = (client: AnyClient) => !sharedBetweenVisitors(client) && (!inBrowser() || ours.has(client))

/** The origin of an address with `http` or `https`. */
function originOf(address: string | URL): string {
  const url = new URL(address)
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new TypeError(
      'torioki: `server.origin` is the address at which the server reaches the site, such as `http://localhost:4000`.',
    )
  }
  return url.origin
}

/** A client of one request: the app's options, its origin, and a `fetch` that sends the visitor's cookie there. */
function ofRequest(
  client: AnyClient,
  server: ToriokiServerOptions = {},
  request: Request | null,
  response: ResponseInit | null,
): AnyClient {
  const { origin: named, baseURL, fetch: given, ...rest } = server
  const origin = originOf(named ?? request?.url ?? NOWHERE)
  const cookie = request?.headers.get('cookie')
  const other: NonNullable<ClientOptions['fetch']> = fetchOf(client) ?? ((asked, init) => fetch(asked, init))
  // A `baseURL` of the client such as `/api` is of the origin.
  const own = forRequest(client as Client, { baseURL: origin })
  return own.create({
    ...rest,
    ...(baseURL !== undefined && { baseURL: new URL(baseURL, origin) }),
    fetch: async (asked, init) => {
      if (new URL(asked.url).origin !== origin) return other(asked, init)
      let sent = asked
      // Never over a cookie that the call has set, and not for a call that wants no credentials.
      if (cookie && asked.credentials !== 'omit' && !asked.headers.has('cookie')) {
        sent = new Request(asked)
        sent.headers.set('cookie', cookie)
      }
      const answer = await (given ?? other)(sent, init)
      if (response) pass(response, renewedBy(answer, sent, cookie))
      return answer
    },
  })
}

/** The clients of one environment injector: in a browser those that were given, on a server ones of its own. */
function provided(): Provided {
  const above = inject(PROVIDED, { optional: true, skipSelf: true })
  const count = inject(COUNT)
  const transfer = inject(TransferState)
  const server = onServerOf(inject(Injector))
  const request = server ? inject(REQUEST, { optional: true }) : null
  const response = server ? inject(RESPONSE_INIT, { optional: true }) : null
  // By the client: given again, the later options count, and the client keeps its place.
  const given = new Map(inject(GIVEN, { self: true }).map((one) => [one.client as AnyClient, one]))
  const of = new Map(above?.of)
  let last!: AnyClient
  for (const [client, options] of given) {
    const key = makeStateKey<Dehydrated>(`torioki:${count.next++}`)
    let own = client
    if (server) {
      const made = ofRequest(client, options.server, request, options.cookies === false ? null : response)
      ours.add(made)
      own = made
      // While the app renders: Angular makes the answer when the app is stable, before it writes the page.
      if (options.status && response) {
        let choose = choosers.get(response)
        if (!choose) {
          choose = statusOfPage((status) => {
            response.status = status
          })
          choosers.set(response, choose)
        }
        onRefused(made, choose)
      }
      // Asked for when the page is written out, when every query that was waited for has its answer.
      transfer.onSerialize(key, () => made.dehydrate())
    } else {
      const answers = transfer.get(key, null)
      if (answers && !sharedBetweenVisitors(own)) own.hydrate(answers)
      transfer.remove(key)
    }
    of.set(client, own)
    last = own
  }
  return { client: last, of }
}

/**
 * The providers: `bootstrapApplication(App, { providers: [provideTorioki({ client: api })] })`. In
 * a browser `query`, `action` and `injectClient` use the client that was given. On a server, where
 * a client that a module exports serves every visitor, each request gets one of its own with the
 * same options, which sends the visitor's cookie to the site's own origin. What it fetched is
 * handed over in `TransferState`, and the browser asks for none of it while it takes the page over.
 * Experimental.
 */
export function provideTorioki<C extends Client | TypedClient<any> = Client>(
  options: ToriokiOptions<C>,
): EnvironmentProviders {
  return makeEnvironmentProviders([
    { provide: GIVEN, multi: true, useValue: options },
    { provide: PROVIDED, useFactory: provided },
    // At the start, so that the answers of the server are taken before anything is read.
    provideEnvironmentInitializer(() => void inject(PROVIDED)),
  ])
}

/** The client that `injector` has for `api`: on a server, the one of this request. */
const ownOf = <A extends AnyClient>(injector: Injector, api: A): A =>
  (injector.get(PROVIDED, null)?.of.get(api) as A | undefined) ?? api

/**
 * The client of the app's providers, in an injection context. With a client, the one that they give
 * for it, or itself when there are none: what `query` and `action` do with theirs. Experimental.
 */
export function injectClient(): Client
export function injectClient<Paths extends {}>(): TypedClient<Paths>
export function injectClient<C extends Client | TypedClient<any>>(api: C): C
export function injectClient(api?: AnyClient): AnyClient {
  assertInInjectionContext(injectClient)
  const given = inject(PROVIDED, { optional: true })
  if (api) return given?.of.get(api) ?? api
  if (!given) throw new Error('torioki: `injectClient()` needs `provideTorioki({ client: api })`.')
  return given.client
}

/**
 * `createSubscriber` of Angular, for a query that lives as long as `owner`. A signal of Angular
 * does not say who reads it, so it is the maker that counts, and not the readers: the query is
 * followed from its first read until `owner` is destroyed. Who reads it, a template, a `computed`
 * of a module or an effect, is told by the signal.
 */
function followedBy(owner: DestroyRef, server: boolean) {
  const version = signal(0)
  const changed = () => version.update((n) => n + 1)
  const createSubscriber: CreateSubscriber = (start) => {
    let stop: (() => void) | undefined
    let gone = false
    owner.onDestroy(() => {
      gone = true
      stop?.()
      stop = undefined
    })
    return () => {
      version()
      // A server renders once, and nothing is followed there: `onServer` waits for the answers.
      if (!stop && !gone && !server) stop = start(changed)
    }
  }
  return { createSubscriber, changed }
}

/**
 * Loads a query on a server, and holds the app back until it has the answer. In an effect, which
 * runs after the inputs of a component are set, and again when the source gives something else, as
 * when it reads the answer of another query.
 */
function onServer(
  injector: Injector,
  source: () => QuerySource,
  load: () => Promise<unknown>,
  changed: () => void,
): void {
  const tasks = injector.get(PendingTasks)
  const first = tasks.add()
  injector.get(DestroyRef).onDestroy(first)
  let asked: string | undefined
  effect(
    () => {
      // A source that throws is reported by Angular, and holds nothing back.
      try {
        const to = source()
        const name = to ? identityOf(typeof to === 'string' || to instanceof URL ? { url: to } : to) : ''
        if (name === asked) return
        asked = name
        const done = tasks.add()
        const tell = () => {
          changed()
          done()
        }
        untracked(load).then(tell, done)
      } finally {
        first()
      }
    },
    { injector },
  )
}

/**
 * A query: `todos = query(api, () => '/todos')` gives `current`, `loading` and `error`. The source
 * is a function that reads signals. It is made in an injection context, or with `injector`, and
 * lives as long as that: nothing is fetched until it is read, and it stops, with its request
 * aborted, when what made it is destroyed. On a server it is loaded without a read, and the HTML
 * waits for its answer. It has the answer when that is one that is handed to the browser: otherwise
 * the HTML has `initial` and `loading`, as the browser has.
 *
 * Read the properties of the query where you use them: a part taken out of it is a copy.
 * Experimental.
 */
export const query = ((api: Client, source: () => QuerySource, options?: InjectorOption) => {
  const { injector: named, ...rest } = options ?? {}
  if (!named) assertInInjectionContext(query)
  const injector = named ?? inject(Injector)
  const client = ownOf(injector, api)
  const server = onServerOf(injector)
  // Not with a client that every visitor shares: nothing of it could be handed to the browser.
  const fetches = server && ofVisitor(client)
  const { createSubscriber, changed } = followedBy(injector.get(DestroyRef), server)
  // On a server the HTML has what the browser is handed, and no more: see `PageOf`.
  const page = () => (server ? (fetches ? 'carried' : 'nothing') : undefined)
  const made = createQuery(createSubscriber, page)(client, source, rest)
  if (fetches) onServer(injector, source, () => made.load(), changed)
  return made
}) as CreateQuery

/**
 * The state of a write: `add = action(api, (todo) => api.post('/todos', todo))` gives `run`,
 * `pending` and `error`. It is made in an injection context, or with `injector`. Experimental.
 */
export const action = ((
  api: AnyClient,
  write: (input: unknown, api: AnyClient) => unknown,
  options?: InjectorOption,
) => {
  if (!options?.injector) assertInInjectionContext(action)
  const injector = options?.injector ?? inject(Injector)
  const { createSubscriber } = followedBy(injector.get(DestroyRef), onServerOf(injector))
  return createAction(createSubscriber)(ownOf(injector, api), write)
}) as CreateAction

/**
 * An answer that comes in parts: `answer = stream(api, (question: string, signal) => open(question, signal))`
 * gives `current`, `pending`, `error`, `run`, `stop` and `reset`. `open` gives the parts, as
 * `readEvents` does, and `reduce` says what `current` is made of them. It is made in an injection
 * context, or with `injector`, and its request ends when what made it is destroyed. Experimental.
 */
export const stream = ((api: AnyClient, open: never, options?: InjectorOption) => {
  const { injector: named, ...rest } = options ?? {}
  if (!named) assertInInjectionContext(stream)
  const injector = named ?? inject(Injector)
  const owner = injector.get(DestroyRef)
  const { createSubscriber } = followedBy(owner, onServerOf(injector))
  const make = createStream(createSubscriber) as (...from: unknown[]) => Stream
  const made = make(ownOf(injector, api), open, rest)
  // Also when nothing has read it yet: it is followed from the first read.
  owner.onDestroy(made.stop)
  return made
}) as CreateStream
