import { afterEach, describe, expect, it, vi } from 'vitest'
import { memoryStore } from '../src/store.js'

afterEach(() => vi.useRealTimers())

describe('memoryStore', () => {
  it('keeps a value for its lifetime', () => {
    vi.useFakeTimers()
    const store = memoryStore()
    store.set('a', '1', 1000, [])
    vi.advanceTimersByTime(999)
    expect(store.get('a')).toBe('1')
    vi.advanceTimersByTime(1)
    expect(store.get('a')).toBeUndefined()
  })

  it('drops the entry that was not used for the longest', () => {
    const store = memoryStore({ max: 2 })
    store.set('a', '1', 10_000, [])
    store.set('b', '2', 10_000, [])
    store.get('a')
    store.set('c', '3', 10_000, [])
    expect(store.get('a')).toBe('1')
    expect(store.get('b')).toBeUndefined()
    expect(store.get('c')).toBe('3')
  })

  it('removes entries by key and by tag', () => {
    const store = memoryStore()
    store.set('a', '1', 10_000, ['x'])
    store.set('b', '2', 10_000, ['y'])
    store.set('c', '3', 10_000, ['x', 'y'])
    store.deleteTags(['x'])
    expect([store.get('a'), store.get('b'), store.get('c')]).toEqual([undefined, '2', undefined])
    store.delete('b')
    expect(store.get('b')).toBeUndefined()
  })

  it('keeps what has a tag of `except` too, the entry and the claim', async () => {
    const store = memoryStore()
    store.set('a', '1', 10_000, ['x'])
    store.set('b', '2', 10_000, ['x', 'y'])
    const fill = await store.claim('c', 10_000, ['x', 'y'])
    const gone = await store.claim('d', 10_000, ['x'])
    store.deleteTags(['x'], ['y'])
    fill('3')
    gone('4')
    expect(['a', 'b', 'c', 'd'].map((key) => store.get(key))).toEqual([undefined, '2', '3', undefined])
  })

  it('stores what was claimed', async () => {
    const store = memoryStore()
    const fill = await store.claim('a', 10_000, [])
    fill('1')
    expect(store.get('a')).toBe('1')
  })

  it.each([
    ['set', (store: ReturnType<typeof memoryStore>) => store.set('a', 'new', 10_000, [])],
    ['delete', (store: ReturnType<typeof memoryStore>) => store.delete('a')],
    ['deleteTags', (store: ReturnType<typeof memoryStore>) => store.deleteTags(['t'])],
  ])('makes a claim worthless with %s', async (name, change) => {
    const store = memoryStore()
    const fill = await store.claim('a', 10_000, ['t'])
    change(store)
    fill('old')
    expect(store.get('a')).toBe(name === 'set' ? 'new' : undefined)
  })

  it('only gives the claim back without a value', async () => {
    const store = memoryStore()
    store.set('a', '1', 10_000, [])
    ;(await store.claim('a', 10_000, []))()
    expect(store.get('a')).toBe('1')
  })

  it.each([0, -1, 1.5, Number.NaN])('refuses max %s', (max) => {
    expect(() => memoryStore({ max })).toThrow('`max`')
  })
})

describe('memoryStore, a value without a lifetime', () => {
  it.each([0, -1, Number.NaN])('stores nothing for %s, and takes no place of another', (ttl) => {
    const store = memoryStore({ max: 1 })
    store.set('a', '1', 10_000, [])
    store.set('b', '2', ttl, [])
    expect(store.get('a')).toBe('1')
    expect(store.get('b')).toBeUndefined()
    store.set('a', '3', ttl, [])
    expect(store.get('a')).toBeUndefined()
  })
})
