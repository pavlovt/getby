/** The function that makes a request: the global `fetch`, SvelteKit's `event.fetch`, `app.request`. */
export type Fetch = (input: Request, init?: RequestInit) => Response | Promise<Response>

export interface RetryOptions {
  /** How many more times to try after the first. */
  attempts: number
  /** Milliseconds before the next try, or a function of the number of tries already repeated (from 0). */
  delay?: number | ((attempt: number) => number)
  /** The statuses after which to try again. */
  statuses?: readonly number[]
  /** The methods that may be sent again. */
  methods?: readonly string[]
}

/** A number is the number of retries. */
export type Retry = number | RetryOptions

export interface NetworkOptions {
  fetch?: Fetch
  /** Milliseconds for one try. */
  timeout?: number
  retry?: Retry
  /** False when the body can be read only once, as a stream. */
  replayable?: boolean
}

const STATUSES = [408, 425, 429, 500, 502, 503, 504]
const METHODS = ['GET', 'HEAD', 'PUT', 'DELETE', 'OPTIONS']
/** A body of one of these has no end to wait for, so the time limit ends with the headers. */
const STREAMS = /^\s*(text\/event-stream|application\/(x-ndjson|jsonl))\b/i

const backoff = (attempt: number) => Math.min(1000 * 2 ** attempt, 30_000)

/** Waits, and rejects with the caller's reason when the caller aborts first. */
function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason)
    const abort = () => {
      clearTimeout(timer)
      reject(signal.reason)
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort)
      resolve()
    }, ms)
    signal.addEventListener('abort', abort, { once: true })
  })
}

async function once(request: Request, fetcher: Fetch | undefined, timeout: number | undefined) {
  const caller = request.signal
  if (caller.aborted) throw caller.reason
  let limit: AbortController | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  if (timeout !== undefined) {
    limit = new AbortController()
    timer = setTimeout(
      () => limit!.abort(new DOMException(`The request took longer than ${timeout} ms`, 'TimeoutError')),
      timeout,
    )
    // The limit also covers reading the body, so the timer stays. It must not keep Node running.
    ;(timer as { unref?: () => void }).unref?.()
  }
  const init = limit && { signal: AbortSignal.any([caller, limit.signal]) }
  try {
    // Called on its own: the browser's `fetch` refuses to be called as a method of another object.
    const response = await (fetcher ? fetcher(request, init) : fetch(request, init))
    if (STREAMS.test(response.headers.get('content-type') ?? '')) clearTimeout(timer)
    return response
  } catch (error) {
    clearTimeout(timer)
    if (caller.aborted) throw caller.reason
    if (limit?.signal.aborted) throw limit.signal.reason
    throw error
  }
}

/**
 * Makes the request with the time limit and the retries. A status of 400 or above is a `Response`,
 * as with `fetch`.
 */
export async function send(request: Request, options: NetworkOptions = {}): Promise<Response> {
  const { fetch: fetcher, timeout, retry = 0, replayable = true } = options
  const {
    attempts,
    delay = backoff,
    statuses = STATUSES,
    methods = METHODS,
  } = typeof retry === 'number' ? ({ attempts: retry } as RetryOptions) : retry
  if (!Number.isInteger(attempts) || attempts < 0) {
    throw new Error(`torioki: \`retry\` is ${attempts}. It is a number of retries, 0 or more.`)
  }
  const again =
    methods.some((method) => method.toUpperCase() === request.method.toUpperCase()) &&
    (replayable || request.body === null)
  const tries = again ? attempts : 0

  for (let attempt = 0; ; attempt++) {
    const last = attempt >= tries
    try {
      const response = await once(last ? request : request.clone(), fetcher, timeout)
      if (last || !statuses.includes(response.status)) return response
      // Not read, so it must be let go or its connection stays taken.
      response.body?.cancel().catch(() => {})
    } catch (error) {
      if (last || request.signal.aborted) throw error
    }
    await wait(typeof delay === 'function' ? delay(attempt) : delay, request.signal)
  }
}
