import { $state } from '@re-runes/angular'
import type { Client } from '../../../src/index.js'
import { bind, type Query, query } from '../../../src/re-runes/angular.js'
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

// The state of a page, which a source reads and which changes just before a drop.
let path = $state<string | null>('/todos')

export const page = {
  go(next: string | null) {
    path = next
  },
}

export function makeList(api: Client) {
  return query<Row>(api, () => path)
}

export function makeBound(api: Client) {
  return bind(api).resource(() => path)
}

/** For the lists of pages: a test file that named the package would be compiled as a rune file. */
export { keyed } from '@re-runes/angular/reactivity'
