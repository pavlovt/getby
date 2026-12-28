import { createSubscriber } from 'svelte/reactivity'
import { createQuery } from './reactive.js'

export type { CreateQuery, Query, QueryCall, QueryOptions, QuerySource, TypedSource } from './reactive.js'

/**
 * A reactive query for Svelte 5: `query(api, () => '/todos')` gives `current`, `loading` and
 * `error`. Nothing is fetched until it is read in a template, a `$derived` or an `$effect`.
 */
export const query = createQuery(createSubscriber)
