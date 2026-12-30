import { describe, expect, it, vi } from 'vitest'
import { ToriokiError } from '../src/errors.js'
import { type ClientEvent, createEvents } from '../src/events.js'

const entry = {
  v: 1 as const,
  url: 'http://test/a',
  status: 200,
  statusText: '',
  headers: [],
  body: '',
  storedAt: 0,
}
const stored: ClientEvent = { type: 'set', key: 'a', tags: ['t'], url: entry.url, entry }

describe('events', () => {
  it('tells every subscriber until it leaves', () => {
    const events = createEvents()
    const listener = vi.fn()
    const first = events.subscribe(listener)
    events.subscribe(listener)
    events.emit(stored)
    first()
    events.emit({ type: 'invalidate', tags: ['t'] })
    expect(listener).toHaveBeenCalledTimes(3)
  })

  it('goes on when one subscriber throws', () => {
    const events = createEvents()
    const report = vi.spyOn(console, 'error').mockImplementation(() => {})
    const listener = vi.fn()
    events.subscribe(() => {
      throw new Error('mine')
    })
    events.subscribe(listener)
    events.emit(stored)
    expect(listener).toHaveBeenCalled()
    expect(report).toHaveBeenCalled()
    report.mockRestore()
  })
})

describe('ToriokiError', () => {
  const request = new Request('http://test/users', { method: 'POST' })

  it('says the method, the URL and the status', () => {
    const response = new Response(null, { status: 404, statusText: 'Not Found' })
    const error = new ToriokiError('http', request, { response, data: { title: 'no' } })
    expect(error.message).toBe('torioki: POST http://test/users: 404 Not Found')
    expect(error).toMatchObject({ name: 'ToriokiError', kind: 'http', status: 404, data: { title: 'no' } })
  })

  it('keeps the cause of a failure without a response', () => {
    const cause = new TypeError('refused')
    const error = new ToriokiError('network', request, { cause })
    expect(error.cause).toBe(cause)
    expect(error.status).toBeUndefined()
    expect(error.message).toContain('network error')
  })
})
