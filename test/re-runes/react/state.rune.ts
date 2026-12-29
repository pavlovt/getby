import { $effect, $state } from '@re-runes/react'
import type { Client } from '../../../src/index.js'
import { bind, type Query, query } from '../../../src/re-runes/react.js'
import type { Row } from '../../contract.js'

/** A value in `$state`, for the contract. */
export function state<V>(value: V) {
  let held = $state.raw(value) as V
  return {
    get: () => held,
    set: (next: V) => {
      held = next
    },
  }
}

// As an app has it: state and a query of the module, whose source reads the state in a getter that
// a component reaches only through `current`.
let id = $state(1)

export const chosen = {
  set(next: number) {
    id = next
  },
}

export const shared: { user?: Query<Row> } = {}

export function makeShared(api: Client) {
  shared.user = query<Row>(api, () => `/users/${id}`)
}

/** Reads the query in an effect, with no component. */
export function watch(seen: (at: string | undefined) => void) {
  return $effect.root(() => {
    $effect(() => seen(shared.user!.current?.at))
  })
}

/** Reads in an effect, with no component, until what it gives is called. */
export function follow(read: () => void) {
  return $effect.root(() => {
    $effect(read)
  })
}

/** A resource of the module, of a client that is bound, as the `api.ts` of an app has it. */
export const kept: { todos?: { readonly current: Row | undefined } } = {}

export function makeKept(api: Client) {
  kept.todos = bind(api).resource<Row>(() => '/todos')
}
