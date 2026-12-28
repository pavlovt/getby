export type ErrorKind = 'http' | 'network' | 'timeout' | 'parse'

/**
 * What a call of the client throws: a status outside 200 to 299, a failure of the network, a time
 * limit or a body that cannot be parsed. An abort by the caller is thrown as it is, not as this.
 */
export class ToriokiError<T = unknown> extends Error {
  override readonly name = 'ToriokiError'
  readonly kind: ErrorKind
  readonly request: Request
  readonly response: Response | undefined
  readonly status: number | undefined
  readonly statusText: string | undefined
  /** The parsed body of the error response. */
  readonly data: T | undefined

  constructor(
    kind: ErrorKind,
    request: Request,
    options: { response?: Response; data?: T; cause?: unknown } = {},
  ) {
    const { response, data, cause } = options
    const what = {
      http: `${response?.status} ${response?.statusText ?? ''}`.trim(),
      network: 'network error',
      timeout: 'timed out',
      parse: `the body could not be parsed (${response?.status})`,
    }[kind]
    super(`torioki: ${request.method} ${request.url}: ${what}`, cause === undefined ? undefined : { cause })
    this.kind = kind
    this.request = request
    this.response = response
    this.status = response?.status
    this.statusText = response?.statusText
    this.data = data
  }
}
