import type { CacheOptions } from './cache.js'
import type { ClientOptions, Kept, RawResponse } from './client.js'
import type { Query } from './fetch.js'
import type { Known } from './memory.js'

/*
 * The types of a client that knows its API: `createClient<paths>()`, with the `paths` that
 * openapi-typescript writes from an OpenAPI document. Nothing here runs.
 */

/** The methods a document names, as it writes them. */
export type Method = 'get' | 'put' | 'post' | 'delete' | 'patch' | 'head' | 'options' | 'trace'

type Get = 'GET' | 'get'
type Post = 'POST' | 'post'
type Other = Exclude<Method | Uppercase<Method>, Get>

/** What the document says of one method of a path. `never` when the path has no such method. */
type Operation<Paths, P, M extends Method> = P extends keyof Paths
  ? M extends keyof Paths[P]
    ? NonNullable<Paths[P][M]>
    : never
  : never

/** The paths of the document that have the method. */
export type PathsOf<Paths, M extends Method> = {
  [P in keyof Paths & string]: [Operation<Paths, P, M>] extends [never] ? never : P
}[keyof Paths & string]

/** A URL with a scheme, a `URL` or a `Request`: another API than the document's. It is taken as it is, and gives `unknown`. */
export type Elsewhere = `${string}://${string}` | URL | Request

type Parameter<O, K extends string> = O extends { parameters: infer A }
  ? K extends keyof A
    ? NonNullable<A[K]>
    : never
  : never

/** The values of `{id}` and the like. `never` when the path has none. */
export type ParamsOf<Paths, P, M extends Method> = Parameter<Operation<Paths, P, M>, 'path'>

/** The query the document declares. `never` when it declares none. */
export type QueryOf<Paths, P, M extends Method> = Parameter<Operation<Paths, P, M>, 'query'>

/** A file of a form is a `string` in the document, and a `Blob` in a call. */
type Form<T> = T extends object
  ? {
      [K in keyof T]: NonNullable<T[K]> extends string
        ? T[K] | Blob
        : NonNullable<T[K]> extends readonly string[]
          ? (string | Blob)[] | Extract<T[K], null | undefined>
          : T[K]
    }
  : T

type Sent<C> = {
  [K in keyof C]: K extends 'multipart/form-data'
    ? Form<C[K]> | FormData
    : K extends 'application/x-www-form-urlencoded'
      ? C[K] | URLSearchParams
      : C[K]
}[keyof C]

type RequestBody<O> = O extends { requestBody?: infer B } ? B : never

/** The body the document declares. `never` when it declares none. */
export type BodyOf<Paths, P, M extends Method> =
  NonNullable<RequestBody<Operation<Paths, P, M>>> extends { content: infer C } ? Sent<C> : never

/** The call can be made without a body: the document declares none, or does not require it. */
type Bodiless<Paths, P, M extends Method> = [BodyOf<Paths, P, M>] extends [never]
  ? true
  : Operation<Paths, P, M> extends { requestBody: {} }
    ? false
    : true

type Success = 200 | 201 | 202 | 203 | 204 | 205 | 206 | 207 | 208 | 226 | '2XX'

type Content<R> = R extends { content: infer C } ? C[keyof C] : undefined

/**
 * What a call gives: the body of the answers from 200 to 299, `undefined` for one without a body.
 * `unknown` when the document declares no such answer.
 */
export type DataOf<Paths, P, M extends Method> =
  Operation<Paths, P, M> extends { responses: infer R }
    ? [keyof R & Success] extends [never]
      ? unknown
      : { [S in keyof R & Success]: Content<R[S]> }[keyof R & Success]
    : unknown

type RequiredKeys<T> = { [K in keyof T]-?: {} extends Pick<T, K> ? never : K }[keyof T]

/** The path parameters of a call: required when the path has any. */
type WithParams<X> = [X] extends [never] ? { params?: never } : { params: X }

/** The query of a call: free when the document declares none, required when it requires a name. */
type WithQuery<X> = [X] extends [never]
  ? { query?: Query }
  : [RequiredKeys<X>] extends [never]
    ? { query?: X }
    : { query: X }

type WithBody<Paths, P, M extends Method> = [BodyOf<Paths, P, M>] extends [never]
  ? { body?: never }
  : Bodiless<Paths, P, M> extends true
    ? { body?: BodyOf<Paths, P, M> }
    : { body: BodyOf<Paths, P, M> }

type Rest = Omit<ClientOptions, 'params' | 'query' | 'body' | 'method' | 'update'>

type Placed<Paths, P, M extends Method> = Rest & {
  /** See `update` of `ClientOptions`. */
  update?: ((answer: DataOf<Paths, P, M>) => unknown) | undefined
} & WithParams<ParamsOf<Paths, P, M>> &
  WithQuery<QueryOf<Paths, P, M>>

/** The options of a typed call. */
export type OptionsOf<Paths, P, M extends Method> = Placed<Paths, P, M> & WithBody<Paths, P, M>

/** `[options]` when the call needs one of them, `[options?]` otherwise. */
type Maybe<O> = {} extends O ? [options?: O] : [options: O]

/** The body and the options of `api.post` and the like. */
type BodyFirst<Paths, P, M extends Method, O = Placed<Paths, P, M> & { body?: never }> =
  Bodiless<Paths, P, M> extends true
    ? [RequiredKeys<O>] extends [never]
      ? [body?: BodyOf<Paths, P, M>, options?: O]
      : [body: BodyOf<Paths, P, M> | undefined, options: O]
    : [body: BodyOf<Paths, P, M>, ...Maybe<O>]

type Bytes = ReadableStream<Uint8Array> | undefined

/** What a `responseType` other than JSON gives, whatever the document says. */
interface Read {
  blob: Blob
  arrayBuffer: ArrayBuffer
  text: string
  stream: Bytes
}

/*
 * A URL that is not of the document is in the same signature as one that is, and not in one of
 * its own: the compiler would show the error of that one for every path that is wrong.
 */
type Url<Paths, M extends Method> = PathsOf<Paths, M> | Elsewhere
type Options<Paths, P, M extends Method> = P extends Elsewhere ? ClientOptions : OptionsOf<Paths, P, M>
type Data<Paths, P, M extends Method> = P extends Elsewhere ? unknown : DataOf<Paths, P, M>

/** `api.get` and `api.delete`: the method is the shortcut's. */
export interface TypedCall<Paths, M extends Method> {
  <P extends Url<Paths, M>, R extends keyof Read>(
    url: P,
    options: Options<Paths, P, M> & { responseType: R },
  ): Promise<Read[R]>
  <P extends Url<Paths, M>>(url: P, ...rest: Maybe<Options<Paths, P, M>>): Promise<Data<Paths, P, M>>
}

/** `api.post`, `api.put` and `api.patch`: the body comes before the options. */
export interface TypedSend<Paths, M extends Method> {
  <P extends Url<Paths, M>, R extends keyof Read>(
    url: P,
    body: P extends Elsewhere
      ? ClientOptions['body']
      : Bodiless<Paths, P, M> extends true
        ? BodyOf<Paths, P, M> | undefined
        : BodyOf<Paths, P, M>,
    options: (P extends Elsewhere ? ClientOptions : Placed<Paths, P, M> & { body?: never }) & {
      responseType: R
    },
  ): Promise<Read[R]>
  <P extends Url<Paths, M>>(
    url: P,
    ...rest: P extends Elsewhere
      ? [body?: ClientOptions['body'], options?: ClientOptions]
      : BodyFirst<Paths, P, M>
  ): Promise<Data<Paths, P, M>>
}

/** `api(url, options)`: a `GET`, or the method that the options name. */
export interface TypedAny<Paths> {
  <M extends Other, P extends Url<Paths, Lowercase<M>>, R extends keyof Read>(
    url: P,
    options: { method: M; responseType: R } & Options<Paths, P, Lowercase<M>>,
  ): Promise<Read[R]>
  <M extends Other, P extends Url<Paths, Lowercase<M>>>(
    url: P,
    options: { method: M } & Options<Paths, P, Lowercase<M>>,
  ): Promise<Data<Paths, P, Lowercase<M>>>
  <P extends Url<Paths, 'get'>, R extends keyof Read>(
    url: P,
    options: { method?: Get; responseType: R } & Options<Paths, P, 'get'>,
  ): Promise<Read[R]>
  <P extends Url<Paths, 'get'>>(
    url: P,
    ...rest: Maybe<{ method?: Get } & Options<Paths, P, 'get'>>
  ): Promise<Data<Paths, P, 'get'>>
}

/** `api.raw`: as `api(url, options)`, with what surrounds the answer. */
export interface TypedRaw<Paths> {
  <M extends Other, P extends Url<Paths, Lowercase<M>>, R extends keyof Read>(
    url: P,
    options: { method: M; responseType: R } & Options<Paths, P, Lowercase<M>>,
  ): Promise<RawResponse<Read[R]>>
  <M extends Other, P extends Url<Paths, Lowercase<M>>>(
    url: P,
    options: { method: M } & Options<Paths, P, Lowercase<M>>,
  ): Promise<RawResponse<Data<Paths, P, Lowercase<M>>>>
  <P extends Url<Paths, 'get'>, R extends keyof Read>(
    url: P,
    options: { method?: Get; responseType: R } & Options<Paths, P, 'get'>,
  ): Promise<RawResponse<Read[R]>>
  <P extends Url<Paths, 'get'>>(
    url: P,
    ...rest: Maybe<{ method?: Get } & Options<Paths, P, 'get'>>
  ): Promise<RawResponse<Data<Paths, P, 'get'>>>
}

type HeadOf<Paths, P> = P extends PathsOf<Paths, 'head'> ? 'head' : 'get'

/** `api.head`: a path that has a `HEAD`, or a `GET`, which answers one too. */
export type TypedHead<Paths> = <P extends Url<Paths, 'get' | 'head'>>(
  url: P,
  ...rest: Maybe<Options<Paths, P, HeadOf<Paths, P>>>
) => Promise<void>

/** The content types that a body may have. `never` for no body. */
type Types<B> = B extends { content: infer C } ? keyof C : never

/**
 * The paths whose `POST` can be a read, as a search is. Not one that takes only a form with files: that
 * has no text for the answer to be kept by, so it is sent every time.
 */
export type SearchesOf<Paths> = {
  [P in PathsOf<Paths, 'post'>]: [Types<RequestBody<Operation<Paths, P, 'post'>>>] extends [never]
    ? P
    : [Types<RequestBody<Operation<Paths, P, 'post'>>>] extends ['multipart/form-data']
      ? never
      : P
}[PathsOf<Paths, 'post'>]

/**
 * What makes a `POST` a read: its own call asks for the cache. `true` and cache options do, and a
 * string of `fetch` does not. No other method can be one, so there are no types for it.
 */
export interface Reading {
  method: Post
  /** `true` or cache options: without them a `POST` is a write. */
  cache: true | (CacheOptions & { mode?: Exclude<RequestCache, 'no-store'> })
}

/** The options of a `POST` that reads. Its `update` would not run: that is of a write. */
type SearchOptions<Paths, P> = Omit<Rest, 'cache'> &
  Reading &
  WithParams<ParamsOf<Paths, P, 'post'>> &
  WithQuery<QueryOf<Paths, P, 'post'>> &
  WithBody<Paths, P, 'post'>

/** What `peek`, `set` and `known` take: a path with a `GET`, or with a `POST` that can be a read. */
type KeptUrl<Paths> = Url<Paths, 'get'> | SearchesOf<Paths>

/** The options of `peek`, `set` and `known`. A path that has only the `POST` takes those of the `POST`. */
type KeptOptions<Paths, P, M> = P extends Elsewhere
  ? ClientOptions
  : [M] extends [Post]
    ? // Not of a path that has a `GET` and no `POST` to read with: its answer would have no type.
      P extends SearchesOf<Paths>
      ? SearchOptions<Paths, P> & { method: M }
      : never
    : P extends PathsOf<Paths, 'get'>
      ? OptionsOf<Paths, P, 'get'>
      : SearchOptions<Paths, P>

type KeptData<Paths, P, M> = [M] extends [Post] ? Data<Paths, P, 'post'> : Data<Paths, P, 'get'>

/**
 * `api.peek`, `api.set` and `api.known`: what is kept for a `GET`, or for a `POST` that reads, has the
 * type of its answer. One signature for both, where `M` is the method that the options name: a method
 * with two signatures does not fit a type that asks for one path of it, and its errors are those of
 * the last one.
 */
export interface TypedKept<Paths> {
  /**
   * What is kept for a call, however old. It never makes a request. For a `POST` that reads:
   * `api.peek('/search', { method: 'POST', body, cache: true })`.
   */
  peek<P extends KeptUrl<Paths>, M extends string = 'GET'>(
    url: P,
    ...rest: Maybe<KeptOptions<Paths, P, M>>
  ): Promise<Kept<KeptData<Paths, P, M>> | undefined>
  /** Writes an answer by hand. False when the call is not one that is cached. */
  set<P extends KeptUrl<Paths>, M extends string = 'GET'>(
    url: P,
    value: KeptData<Paths, P, M>,
    ...rest: Maybe<KeptOptions<Paths, P, M>>
  ): Promise<boolean>
  /** What the client knows of a call at once, without a read of the store. */
  known<P extends KeptUrl<Paths>, M extends string = 'GET'>(
    url: P,
    ...rest: Maybe<KeptOptions<Paths, P, M>>
  ): Known<KeptData<Paths, P, M>> | undefined
}

/**
 * A `GET` of the document as the source of a query: the URL with the options of the call, or the
 * URL alone when the call needs none of them.
 */
export type PathSource<Paths, P extends PathsOf<Paths, 'get'>> =
  | ({ url: P } & OptionsOf<Paths, P, 'get'>)
  | ([RequiredKeys<OptionsOf<Paths, P, 'get'>>] extends [never] ? P : never)

/** A `POST` of the document that reads, as the source of a query. */
export type SearchSource<Paths, P extends SearchesOf<Paths>> = { url: P } & SearchOptions<Paths, P>
