import { describe, expect, it } from 'vitest'
import { identityOf, sameData } from '../src/identity.js'

describe('identityOf', () => {
  const pairs: [string, () => unknown, () => unknown][] = [
    ['a URL', () => new URL('http://test/a?x=1'), () => new URL('http://test/a?x=2')],
    ['a Date', () => new Date(1000), () => new Date(2000)],
    ['URLSearchParams', () => new URLSearchParams({ x: '1' }), () => new URLSearchParams({ x: '2' })],
    ['Headers', () => new Headers({ 'x-a': '1' }), () => new Headers({ 'x-a': '2' })],
  ]
  for (const [name, one, other] of pairs) {
    it(`tells ${name} by what it says, also inside an object`, () => {
      expect(identityOf(one())).toBe(identityOf(one()))
      expect(identityOf(one())).not.toBe(identityOf(other()))
      expect(identityOf({ value: one() })).toBe(identityOf({ value: one() }))
      expect(identityOf({ value: one() })).not.toBe(identityOf({ value: other() }))
    })
  }

  it('does not mix up a value and the text of it', () => {
    expect(identityOf(new URL('http://test/a'))).not.toBe(identityOf('http://test/a'))
    expect(identityOf(new Date(1000))).not.toBe(identityOf(1000))
    expect(identityOf(new URLSearchParams('x=1'))).not.toBe(identityOf('x=1'))
    expect(identityOf(new Headers({ x: '1' }))).not.toBe(identityOf({ x: '1' }))
  })

  it('has no order of headers', () => {
    const one = new Headers([
      ['x-a', '1'],
      ['x-b', '2'],
    ])
    const other = new Headers([
      ['X-B', '2'],
      ['X-A', '1'],
    ])
    expect(identityOf(one)).toBe(identityOf(other))
  })

  it('takes an object that is not plain as itself', () => {
    const blob = new Blob(['a'])
    expect(identityOf(blob)).toBe(identityOf(blob))
    expect(identityOf(blob)).not.toBe(identityOf(new Blob(['a'])))
  })
})

describe('sameData', () => {
  it('does not take an array for an object, nor two that are not plain for the same', () => {
    expect(sameData({}, [])).toBe(false)
    expect(sameData([], {})).toBe(false)
    expect(sameData(new Map(), new Map())).toBe(false)
  })
})
