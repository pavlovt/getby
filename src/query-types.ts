/*
 * The types that `query()` and `useQuery()` share. No entry exports this file: they are not part of
 * what getby promises.
 */
import type { TypedClient } from './client.js'
import type { QuerySource } from './reactive.js'
import type { DataOf, PathSource, PathsOf, Reading, SearchesOf, SearchSource } from './typed.js'

type Nothing = null | undefined | false

/** The document of a client that knows its API. `never` for any other client. */
type PathsIn<A> = A extends TypedClient<infer Paths> ? (unknown extends Paths ? never : Paths) : never

/** What a source may give when the client knows its API: a `GET` of the document, a `POST` that reads, or nothing. */
type Sources<Paths> =
  | { [P in PathsOf<Paths, 'get'>]: PathSource<Paths, P> }[PathsOf<Paths, 'get'>]
  | { [P in SearchesOf<Paths>]: SearchSource<Paths, P> }[SearchesOf<Paths>]

/** A source is read as it is written, so its lists are read-only ones: they are taken too. */
type Written<T> = T extends (...args: never[]) => unknown
  ? T
  : T extends readonly (infer E)[]
    ? readonly Written<E>[]
    : T extends object
      ? { readonly [K in keyof T]: Written<T[K]> }
      : T

export type SourceOf<A> = Written<[PathsIn<A>] extends [never] ? QuerySource : Sources<PathsIn<A>> | Nothing>

/**
 * The answer of a `POST` that reads. A source is not searched for names that do not belong in it, so one
 * that lacks its body passes as the `GET` of its path: it gives `unknown`, not the type of that `GET`.
 */
type Found<Paths, S, P> =
  P extends SearchesOf<Paths>
    ? S extends Written<SearchSource<Paths, P>>
      ? DataOf<Paths, P, 'post'>
      : unknown
    : unknown

/** The answer of the path that a source gives: of each of them, when it gives one or another. */
type Answer<Paths, S> = S extends { url: infer P }
  ? S extends Written<Reading>
    ? Found<Paths, S, P>
    : DataOf<Paths, P, 'get'>
  : S extends string
    ? DataOf<Paths, S, 'get'>
    : never

/** The type that a call of another typed client carries in `~data`. `never` when it carries none. */
type Carried<S> = S extends { '~data'?: infer T } ? (unknown extends T ? never : T) : never

/**
 * What a query holds: the answer of the document. For any other client: the type that the source
 * carries, or else the type of `initial`.
 */
export type Held<A, S, I> = [PathsIn<A>] extends [never]
  ? [Carried<S>] extends [never]
    ? [I] extends [undefined]
      ? unknown
      : I
    : Carried<S>
  : Answer<PathsIn<A>, S>
export type InitialOf<A, S> = [PathsIn<A>] extends [never]
  ? [Carried<S>] extends [never]
    ? unknown
    : Carried<S> | undefined
  : Answer<PathsIn<A>, S> | undefined
