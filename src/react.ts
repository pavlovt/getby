'use client'

/**
 * getby in React: `useQuery`, `useAction` and `useStream`, and for a server that renders pages a provider that
 * gives each render a client of its own, and `<Hydrate>` for what the server has fetched.
 */
import {
  createContext,
  createElement,
  Fragment,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from 'react'
import { inBrowser } from './cache.js'
import { type Client, forRequest, sharedBetweenVisitors, type TypedClient } from './client.js'
import { refuseFunction } from './fetch.js'
import type { Dehydrated } from './memory.js'
import type { Held, InitialOf, SourceOf } from './query-types.js'
import {
  type Action,
  type CreateStream,
  createHookAction,
  createHookQuery,
  createHookStream,
  type HookStream,
  type OpenStream,
  type Query,
  type QueryOptions,
  type QuerySource,
  type SelectOptions,
  type Stream,
  type StreamOptions,
  type TypedSource,
} from './reactive.js'

export type {
  Action,
  NewValue,
  OpenStream,
  Query,
  QueryCall,
  QueryOptions,
  QuerySource,
  RunOptions,
  SelectOptions,
  Stream,
  StreamOptions,
  StreamResult,
  TypedSource,
} from './reactive.js'

type AnyClient = Client | TypedClient<any>

/** The client of the nearest provider, and for each client that a provider was given, the one it gives. */
interface Provided {
  client: AnyClient
  of: Map<AnyClient, AnyClient>
}

const Context = createContext<Provided | undefined>(undefined)

/**
 * On a server a path has no page to be resolved against. A query asks for nothing there, so the
 * address is only compared: the answers that the server hands over are named by their path.
 */
const NOWHERE = 'http://getby.invalid'

/** The props of `<GetbyProvider client={api}>`. */
export interface GetbyProviderProps {
  /** The client of the app, such as a module exports. */
  client: AnyClient
  /**
   * On a server, where the client has no `baseURL`: the origin of the site, for a call that a
   * component makes by itself while the page is rendered. A query never makes one there.
   */
  baseURL?: string | URL | undefined
  /** The app. */
  children?: ReactNode
}

/**
 * Gives the components below it their client. In a browser that is `client`. On a server, where a
 * client that a module exports serves every visitor, it is one of this render's own with the same
 * options, which starts with nothing: `<Hydrate>` gives it what the server has fetched.
 */
export function GetbyProvider({ client, baseURL, children }: GetbyProviderProps): ReactNode {
  const above = useContext(Context)
  refuseFunction(baseURL)
  const base = baseURL === undefined ? undefined : String(baseURL)
  const value = useMemo<Provided>(() => {
    // A provider above for the same client has its own already, with what was handed to it.
    const given = above?.of.get(client)
    const own = given ?? (inBrowser() ? client : forRequest(client, { baseURL: base ?? NOWHERE }))
    return { client: own, of: new Map(above?.of).set(client, own) }
  }, [client, above, base])
  return createElement(Context.Provider, { value }, children)
}

/** The client that a provider gives for `api`: on a server, the one of this render. */
function useOwn<C extends AnyClient>(api: C): C {
  return (useContext(Context)?.of.get(api) as C | undefined) ?? api
}

/**
 * The client of the nearest `<GetbyProvider>`. With a client, the one that a provider above
 * gives for it, or itself when there is none: what `useQuery` and `useAction` do with theirs.
 */
export function useClient(): Client
export function useClient<Paths extends {}>(): TypedClient<Paths>
export function useClient<C extends Client | TypedClient<any>>(api: C): C
export function useClient(api?: AnyClient): AnyClient {
  const provided = useContext(Context)
  if (api) return provided?.of.get(api) ?? api
  if (!provided) throw new Error('getby: `useClient()` needs a `<GetbyProvider client={api}>` above it.')
  return provided.client
}

/** The props of `<Hydrate data={answers}>`. */
export interface HydrateProps {
  /** What `api.dehydrate()` gave on the server. */
  data: Dehydrated | null | undefined
  /** Whose answers they are, when there is more than one provider. Without it: the nearest provider's. */
  client?: AnyClient | undefined
  /** What reads the answers. */
  children?: ReactNode
}

/** For each client, what it was given already: a render runs more than once. */
const taken = new WeakMap<AnyClient, WeakSet<object>>()

/**
 * Gives the client what the server has fetched, before the components below it are rendered: on
 * the server, so that the HTML has the data, and in the browser, so that the page is the same and
 * asks for nothing while it is taken over.
 */
export function Hydrate({ data, client, children }: HydrateProps): ReactNode {
  const provided = useContext(Context)
  const target = client ? (provided?.of.get(client) ?? client) : provided?.client
  if (!target) {
    throw new Error('getby: `<Hydrate>` needs a `<GetbyProvider client={api}>` above it, or a `client`.')
  }
  if (data) {
    let seen = taken.get(target)
    if (!seen) {
      seen = new WeakSet()
      taken.set(target, seen)
    }
    if (!seen.has(data)) {
      if (sharedBetweenVisitors(target)) {
        throw new Error(
          'getby: `<Hydrate>` is rendered on a server with a client that serves every visitor. ' +
            'Put a `<GetbyProvider client={api}>` above it: it gives each render a client of its own.',
        )
      }
      // In a render, so that the queries below read it at once. A second time changes nothing.
      target.hydrate(data)
      seen.add(data)
    }
  }
  return createElement(Fragment, null, children)
}

/**
 * The signatures of `CreateQuery`, with a source that is a value. See there for their order.
 */
export interface UseQuery {
  /**
   * With a client that knows its API, the path that the source gives says the type of the answer.
   * With any other client it is the type that the source carries, that of `initial`, or `unknown`.
   */
  <A extends Client | TypedClient<any>, const S extends SourceOf<A>, I extends InitialOf<A, S> = undefined>(
    api: A,
    source: S,
    options?: Omit<QueryOptions<Held<A, S, I>>, 'initial'> & { initial?: I },
  ): Query<Held<A, S, I>, [I] extends [undefined] ? Held<A, S, I> | undefined : Held<A, S, I>>
  <A extends Client | TypedClient<any>, const S extends SourceOf<A>, R>(
    api: A,
    source: S,
    options: SelectOptions<Held<A, S, undefined>, R> & { initial: R },
  ): Query<Held<A, S, undefined>, R>
  <A extends Client | TypedClient<any>, const S extends SourceOf<A>, R>(
    api: A,
    source: S,
    options: SelectOptions<Held<A, S, undefined>, R>,
  ): Query<Held<A, S, undefined>, R | undefined>
  <T, R>(api: Client, source: TypedSource<T>, options: SelectOptions<T, R> & { initial: R }): Query<T, R>
  <T, R>(api: Client, source: TypedSource<T>, options: SelectOptions<T, R>): Query<T, R | undefined>
  <T, R>(api: Client, source: QuerySource, options: SelectOptions<T, R> & { initial: R }): Query<T, R>
  <T, R>(api: Client, source: QuerySource, options: SelectOptions<T, R>): Query<T, R | undefined>
  <T>(api: Client, source: TypedSource<T>, options: QueryOptions<T> & { initial: T }): Query<T, T>
  <T>(api: Client, source: TypedSource<T>, options?: QueryOptions<T>): Query<T>
  <T>(api: Client, source: QuerySource, options: QueryOptions<T> & { initial: T }): Query<T, T>
  <T = unknown>(api: Client, source: QuerySource, options?: QueryOptions<T>): Query<T>
  <A extends Client | TypedClient<any>, const S extends SourceOf<A>, I extends InitialOf<A, S> = undefined>(
    api: A,
    source: S,
    options?: Omit<QueryOptions<Held<A, S, I>>, 'initial'> & { initial?: I },
  ): Query<Held<A, S, I>, [I] extends [undefined] ? Held<A, S, I> | undefined : Held<A, S, I>>
}

const NONE: QueryOptions = {}

/**
 * A query in a component: `useQuery(api, '/todos')` gives `current`, `loading` and `error`, and
 * fetches while the component is shown. The source is a value: a URL, a URL with the options of a
 * call, or nothing (`null`, `undefined`, `false`) for no request. Equal values are one source, so
 * an object written in the component needs no `useMemo`.
 *
 * A render changes nothing, because React may throw it away: the query goes over to a new source
 * in an effect. Below a `<GetbyProvider>` that was given `api`, it uses the client of the
 * provider, which on a server is the render's own.
 */
export const useQuery = ((api: AnyClient, source: QuerySource, options: QueryOptions = NONE) => {
  const client = useOwn(api)
  // The first source and options make it. After that it goes over to the ones of each render that stays.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a query is made once for a client.
  const made = useMemo(() => createHookQuery(client, source, options), [client])
  const shown = useSyncExternalStore(
    made.subscribe,
    () => made.snapshot(source, options, true),
    // On a server, and while the browser takes its HTML over: nothing is about to load.
    () => made.snapshot(source, options, false),
  )
  useEffect(() => made.go(source, options))
  return useMemo(() => {
    const { refetch, invalidate, set, change, load, stop, clear } = made.query
    return { ...shown, refetch, invalidate, set, change, load, stop, clear }
  }, [shown, made])
  // The types are checked where it is called, as those of `query` are.
}) as UseQuery

/**
 * The state of a write: `useAction(api, (todo) => api.post('/todos', todo))` gives `run`,
 * `pending`, `error` and `reset`. `run` stays the same function, and runs the `write` of the last render.
 */
export function useAction<A extends Client | TypedClient<any>, Input = void, Out = unknown>(
  api: A,
  write: (input: Input, api: A) => Out | PromiseLike<Out>,
): Action<Input, Out> {
  const client = useOwn(api)
  const latest = useRef(write)
  useEffect(() => {
    latest.current = write
  })
  const made = useMemo(
    () => createHookAction(client, (input: Input, own: A) => latest.current(input, own)),
    [client],
  )
  const shown = useSyncExternalStore(made.subscribe, made.snapshot, made.snapshot)
  return useMemo(() => ({ ...shown, run: made.run, reset: made.reset }), [shown, made])
}

/** The type of `useStream`: the signatures of `stream` in the other entries. */
export type UseStream = CreateStream

/**
 * An answer that comes in parts: `useStream(api, (question: string, signal) => open(question, signal))`
 * gives `current`, `pending`, `error`, `run`, `stop` and `reset`. `open` gives the parts, as
 * `readEvents` does, and `reduce` says what `current` is made of them. `run`, `stop` and `reset`
 * stay the same functions, and use the `open` and the `reduce` of the last render; `initial` is
 * that of the first. The request ends when the component goes.
 */
export const useStream = ((
  api: AnyClient,
  open: OpenStream<unknown, unknown>,
  options?: StreamOptions<unknown, unknown>,
) => {
  const client = useOwn(api)
  const latest = useRef({ open, reduce: options?.reduce })
  useEffect(() => {
    latest.current = { open, reduce: options?.reduce }
  })
  // biome-ignore lint/correctness/useExhaustiveDependencies: a stream is made once for a client.
  const made = useMemo(() => {
    const first = options?.reduce
    const make = createHookStream as (...from: unknown[]) => HookStream<unknown, unknown>
    return make(
      client,
      (input: unknown, signal: AbortSignal) => latest.current.open(input, signal),
      // With a `reduce` at the first render, there is one at each.
      first
        ? {
            initial: options?.initial,
            reduce: (value: unknown, part: unknown) => (latest.current.reduce ?? first)(value, part),
          }
        : options,
    )
  }, [client])
  const shown = useSyncExternalStore(made.subscribe, made.snapshot, made.snapshot)
  return useMemo(
    () => ({ ...shown, run: made.run, stop: made.stop, reset: made.reset }) as Stream<unknown, unknown>,
    [shown, made],
  )
}) as UseStream
