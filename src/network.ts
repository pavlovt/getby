/** The function that makes a request: the global `fetch`, SvelteKit's `event.fetch`, `app.request`. */
export type Fetch = (input: Request, init?: RequestInit) => Response | Promise<Response>

/** What `retry` takes: `retry: { attempts: 2, delay: 500 }`. */
export interface RetryOptions {
  /** How many more times to try after the first. */
  attempts: number
  /** Milliseconds before the next try, or a function of the number of tries already repeated (from 0). */
  delay?: number | ((attempt: number) => number)
  /** The statuses after which to try again. */
  statuses?: readonly number[]
  /** The methods that may be sent again. */
  methods?: readonly string[]
  /**
   * The longest wait the server's `Retry-After` (or `retry-after-ms`) may ask for, in milliseconds.
   * A longer one is cut to this. 60 000.
   */
  maxRetryAfter?: number
  /**
   * Adds an `Idempotency-Key` header to a `POST` or `PATCH`, the same for every attempt, and lets
   * them be sent again. Only for a server that knows the header, such as Hino's `@Idempotent()`.
   */
  idempotencyKey?: boolean
  /**
   * Runs before the wait for each retry. It only looks: what it throws goes to `console.error`.
   * The body of `request` is that of the next attempt, so do not read it.
   */
  onRetry?: (context: {
    /** As `delay` gets it: the number of tries already repeated, from 0. */
    attempt: number
    request: Request
    /** The answer that is tried again. It may be read. Not there for a failure of `fetch`. */
    response?: Response
    /** What `fetch` threw, or the time limit. */
    error?: unknown
    /** The milliseconds that are waited now. */
    delay: number
  }) => unknown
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
  /** It reads, whatever its method: it is sent again as a `GET` is. */
  reads?: boolean
  /** Waited for before each attempt: `offline: 'wait'`. */
  ready?: (() => Promise<void> | undefined) | undefined
  /** Fields that are not of `RequestInit`, such as Node's `dispatcher`, given to `fetch` as they are. */
  extras?: Record<string, unknown>
}

const STATUSES = [408, 425, 429, 500, 502, 503, 504]
const METHODS = ['GET', 'HEAD', 'PUT', 'DELETE', 'OPTIONS']
/** A body of one of these has no end to wait for, so the time limit ends with the headers. */
const STREAMS = /^\s*(text\/event-stream|application\/(x-ndjson|ndjson|jsonl))\b/i

/** The longest wait of a timer. */
const LONGEST = 2_147_483_647

/** The time limit of an answer whose body is still to be read, and how many copies of it there are. */
interface Limit {
  end: () => void
  copies: number
  /** The answer whose place another took: a hook may have left its body unread. */
  first?: Response
}
const limits = new WeakMap<Response, Limit>()

/** The request and the answer of a stream that was fetched: its reader names them in a failure. */
const sources = new WeakMap<ReadableStream, { request: Request; response: Response }>()

export const sourceOf = (stream: ReadableStream) => sources.get(stream)

/** The body was read to its end, so every copy of it has all of it: the time limit ends. */
export function finished(response: Response): void {
  const limit = limits.get(response)
  if (!limit) return
  limit.end()
  // Not read and not in the answer that was: it would hold its connection, with no limit left.
  if (limit.first && !limit.first.bodyUsed) limit.first.body?.cancel().catch(() => {})
}

/** Lets a body go that is not read, or its connection stays taken. The time limit ends with the last copy. */
export function letGo(response: Response): void {
  response.body?.cancel().catch(() => {})
  const limit = limits.get(response)
  if (!limit) return
  limits.delete(response)
  if (--limit.copies === 0) limit.end()
}

/** A copy under the same time limit. */
export function copyOf(response: Response): Response {
  const copy = response.clone()
  const limit = limits.get(response)
  if (limit) {
    limit.copies++
    limits.set(copy, limit)
  }
  return copy
}

/** Another `Response` takes the place of one, and its time limit. */
export function passOn(from: Response, to: Response): void {
  if (from === to) return
  // Also with no time limit: the first answer may be left unread.
  const limit = limits.get(from) ?? { end: () => {}, copies: 1 }
  limit.first ??= from
  limits.delete(from)
  // The other may have a limit of its own, as an answer of `api.fetch` that a hook gave has: both end.
  const other = limits.get(to)
  if (other) {
    const { end } = limit
    limit.end = () => {
      end()
      other.end()
    }
  }
  limits.set(to, limit)
}

/** Throws for a `timeout` that no timer can wait for. */
export function checkTimeout(timeout: unknown): void {
  if (timeout === undefined) return
  if (typeof timeout !== 'number' || !(timeout > 0) || timeout > LONGEST) {
    throw new TypeError(
      `getby: \`timeout\` is ${String(timeout)}. It is a number of milliseconds above 0, at most ${LONGEST}.`,
    )
  }
}

/** Throws for a `retry` that is no number of retries: a mistake of the caller, not a failure of the network. */
export function checkRetry(retry: Retry | undefined): void {
  if (retry === undefined) return
  const attempts = typeof retry === 'number' ? retry : retry?.attempts
  if (!Number.isInteger(attempts) || attempts < 0) {
    throw new TypeError(`getby: \`retry\` is ${String(attempts)}. It is a number of retries, 0 or more.`)
  }
}

// Between half and the whole, so that who failed together does not try again together.
const backoff = (attempt: number) => Math.min(1000 * 2 ** attempt, 30_000) * (0.5 + Math.random() / 2)

/** How long the server asks to wait, in milliseconds, or nothing when it does not say. */
function retryAfter(headers: Headers): number | undefined {
  // OpenAI and Anthropic send this one, more exact than the seconds of `Retry-After`.
  const ms = headers.get('retry-after-ms')?.trim()
  if (ms && /^\d+(\.\d+)?$/.test(ms)) return Number(ms)
  const value = headers.get('retry-after')?.trim()
  if (!value) return undefined
  if (/^\d+$/.test(value)) return Number(value) * 1000
  // Or an HTTP date.
  const at = Date.parse(value)
  return Number.isNaN(at) ? undefined : Math.max(0, at - Date.now())
}

/** A random key. `randomUUID` is only there on a page served securely. */
function randomKey(): string {
  if (crypto.randomUUID) return crypto.randomUUID()
  return [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/**
 * A signal that aborts with the first of two, and what lets go of them once it is not needed.
 * By hand where there is no `AbortSignal.any`: Safari before 17.4, Chrome before 116, Firefox before 124.
 */
export function eitherSignal(first: AbortSignal, second: AbortSignal): { signal: AbortSignal; end(): void } {
  if (AbortSignal.any) return { signal: AbortSignal.any([first, second]), end() {} }
  const joined = new AbortController()
  const ends: (() => void)[] = []
  const end = () => {
    for (const one of ends.splice(0)) one()
  }
  for (const signal of [first, second]) {
    const abort = () => {
      end()
      joined.abort(signal.reason)
    }
    if (signal.aborted) {
      abort()
      break
    }
    signal.addEventListener('abort', abort, { once: true })
    ends.push(() => signal.removeEventListener('abort', abort))
  }
  return { signal: joined.signal, end }
}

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

/** Waits for `task`, which does not reject, and rejects with the caller's reason when the caller aborts first. */
function unlessAborted(task: Promise<unknown>, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason)
    if (signal.aborted) return abort()
    signal.addEventListener('abort', abort, { once: true })
    void task.then(() => {
      signal.removeEventListener('abort', abort)
      resolve()
    })
  })
}

async function once(
  request: Request,
  fetcher: Fetch | undefined,
  timeout: number | undefined,
  extras: Record<string, unknown> | undefined,
) {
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
    // The limit also covers reading the body, so the timer stays until the body is read or let go.
    // It must not keep Node running.
    ;(timer as { unref?: () => void }).unref?.()
  }
  const signal = limit && eitherSignal(caller, limit.signal).signal
  const init = signal || extras ? ({ ...extras, ...(signal && { signal }) } as RequestInit) : undefined
  try {
    // Called on its own: the browser's `fetch` refuses to be called as a method of another object.
    const response = await (fetcher ? fetcher(request, init) : fetch(request, init))
    const streams = STREAMS.test(response.headers.get('content-type') ?? '')
    if (streams && response.body) sources.set(response.body, { request, response })
    if (timer !== undefined) {
      const bodiless = response.body === null || request.method === 'HEAD'
      if (bodiless || streams) clearTimeout(timer)
      else limits.set(response, { end: () => clearTimeout(timer), copies: 1 })
    }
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
  const { fetch: fetcher, timeout, retry = 0, replayable = true, reads = false } = options
  checkTimeout(timeout)
  checkRetry(retry)
  const {
    attempts,
    delay = backoff,
    statuses = STATUSES,
    methods = METHODS,
    maxRetryAfter = 60_000,
    idempotencyKey = false,
    onRetry,
  } = typeof retry === 'number' ? ({ attempts: retry } as RetryOptions) : retry
  const method = request.method.toUpperCase()
  const read = reads && methods === METHODS
  const keyed = idempotencyKey && attempts > 0 && (method === 'POST' || method === 'PATCH')
  const again =
    (keyed || read || methods.some((one) => one.toUpperCase() === method)) &&
    (replayable || request.body === null)
  const tries = again ? attempts : 0
  // Set once, before the request is copied for the attempts, so that they all have the same.
  if (keyed && again && !request.headers.has('idempotency-key')) {
    request.headers.set('idempotency-key', randomKey())
  }

  for (let attempt = 0; ; attempt++) {
    const last = attempt >= tries
    let answer: Response | undefined
    let failure: unknown
    if (options.ready) await options.ready()
    try {
      const response = await once(last ? request : request.clone(), fetcher, timeout, options.extras)
      if (last || !statuses.includes(response.status)) return response
      answer = response
    } catch (error) {
      if (last || request.signal.aborted) throw error
      failure = error
    }
    // What the server says is over the delay of its own.
    const asked = answer && retryAfter(answer.headers)
    const own = () => (typeof delay === 'function' ? delay(attempt) : delay)
    let ms: number
    try {
      ms = asked === undefined ? own() : Math.min(asked, maxRetryAfter)
      if (onRetry) {
        const what = answer ? { response: answer } : { error: failure }
        const told = (async () => onRetry({ attempt, request, delay: ms, ...what }))().catch((error) =>
          console.error(error),
        )
        // An abort is heard while the hook runs too.
        await unlessAborted(told, request.signal)
      }
    } finally {
      // Not read by now, it must be let go or its connection stays taken.
      if (answer) letGo(answer)
    }
    await wait(ms, request.signal)
  }
}
