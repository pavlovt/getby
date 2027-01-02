// @vitest-environment node
/** `getby.js/re-runes`, which a rune file imports that is written once for React, Vue and Angular. */
import { readFileSync } from 'node:fs'
import { describe, expect, expectTypeOf, it } from 'vitest'
import { type Client, createClient } from '../src/index.js'
import type * as angular from '../src/re-runes/angular.js'
import * as neutral from '../src/re-runes/index.js'
import type * as react from '../src/re-runes/react.js'
import type * as vue from '../src/re-runes/vue.js'

type Neutral = typeof neutral

describe('getby.js/re-runes', () => {
  it('promises nothing that one of the three frameworks does not give', () => {
    expectTypeOf<typeof react>().toExtend<Neutral>()
    expectTypeOf<typeof vue>().toExtend<Neutral>()
    expectTypeOf<typeof angular>().toExtend<Neutral>()
  })

  it('leaves out nothing that all three give', () => {
    expectTypeOf<Neutral>().toEqualTypeOf<typeof react>()
    expectTypeOf<Neutral>().toEqualTypeOf<typeof vue>()
    expectTypeOf<Neutral>().toEqualTypeOf<typeof angular>()
  })

  it('has the resource of re-runes in its types, and not `any`', () => {
    type Resource = ReturnType<typeof neutral.bind>['resource']
    expectTypeOf<Resource>().not.toBeAny()
    expectTypeOf<Resource>().toEqualTypeOf<ReturnType<typeof react.bind>['resource']>()
    type Pages = ReturnType<typeof neutral.bind>['pages']
    expectTypeOf<Pages>().not.toBeAny()
    expectTypeOf<Pages>().toEqualTypeOf<ReturnType<typeof react.bind>['pages']>()
  })

  it('reads the types of a fetcher', () => {
    const typed = createClient<{
      '/me': { get: { responses: { 200: { content: { 'application/json': 1 } } } } }
    }>()
    const use = (_: (bind: typeof react.bind) => unknown) => {}
    use((bind) => {
      const { resource } = bind(typed)
      const one = resource(
        () => (Math.random() > 0.5 ? 7 : null),
        async (id, { api, signal }) => {
          expectTypeOf(id).toEqualTypeOf<number>()
          expectTypeOf(api).toEqualTypeOf<Client>()
          expectTypeOf(signal).toEqualTypeOf<AbortSignal>()
          return { id }
        },
        { tags: (id) => ['a', ['user', id]] },
      )
      expectTypeOf(one.current).toEqualTypeOf<{ id: number } | undefined>()
      const list = resource(
        () => 'a',
        async (_, { api }: react.FetcherContext<typeof typed>) => {
          expectTypeOf(api).toEqualTypeOf<typeof typed>()
          return [1]
        },
        { initial: [] },
      )
      expectTypeOf(list.current).toEqualTypeOf<number[]>()
      return resource<string>(() => '/a')
    })
  })

  it('exports the types that each of the three exports', () => {
    const typesOf = (file: string) =>
      /^export type \{[^}]*\} from '\.\.\/reactive\.js'$/m.exec(
        readFileSync(`src/re-runes/${file}.ts`, 'utf8').replaceAll('\r\n', '\n'),
      )?.[0]
    expect(typesOf('index')).toBeDefined()
    for (const framework of ['react', 'vue', 'angular']) expect(typesOf(framework)).toBe(typesOf('index'))
  })

  it('has four functions, and each says that the file was not compiled', () => {
    expect(Object.keys(neutral).sort()).toEqual(['action', 'bind', 'query', 'stream'])
    for (const [name, run] of Object.entries(neutral)) {
      let thrown: unknown
      try {
        ;(run as () => unknown)()
      } catch (error) {
        thrown = error
      }
      expect(thrown).toBeInstanceOf(Error)
      const { message } = thrown as Error
      expect(message).toContain(`getby: ${name} of getby.js/re-runes ran in a file that was not compiled.`)
      for (const framework of ['react', 'vue', 'angular']) expect(message).toContain(`@re-runes/${framework}`)
      expect(message).toContain('0.19 or later')
    }
  })
})
