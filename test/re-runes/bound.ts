import type { Client } from '../../src/index.js'
import type { Bind, CreateAction, CreateQuery, CreateStream } from '../../src/reactive.js'
import { contract, type Entry } from '../contract.js'

interface Own {
  query: CreateQuery
  action: CreateAction
  stream: CreateStream
  bind: Bind
}

/**
 * The `query`, `action` and `stream` of an entry, called as its own are, which go through
 * `bind(api)` while the contract runs a second time: what `bind` gives has to pass every case that
 * the entry's own pass.
 */
export function either<E extends Own>(own: E) {
  let bound = false
  type Loosely = (...given: unknown[]) => never
  const through =
    (name: 'query' | 'action' | 'stream') =>
    (api: Client, ...rest: unknown[]) =>
      bound ? (own.bind(api)[name] as Loosely)(...rest) : (own[name] as Loosely)(api, ...rest)
  return {
    query: through('query') as E['query'],
    action: through('action') as E['action'],
    stream: through('stream') as E['stream'],
    /** The contract with the entry's own three, and again with those of `bind(api)`. */
    contract(name: string, make: () => Entry) {
      const as = (next: boolean) => () => {
        bound = next
        return make()
      }
      contract(name, as(false))
      contract(`${name}, of bind(api)`, as(true))
    },
  }
}
