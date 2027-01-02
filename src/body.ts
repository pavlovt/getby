import { GetbyError } from './errors.js'

/** What a body is read as, in place of what its content type says: `responseType: 'blob'`. */
export type ResponseType = 'json' | 'text' | 'blob' | 'arrayBuffer' | 'stream'

/** How a body is read: `{ responseType, parseJson }`. */
export interface ParseOptions {
  /** By the content type when left out. */
  responseType?: ResponseType
  /** In place of `JSON.parse`, for dates or big numbers. */
  parseJson?: (text: string) => unknown
}

const JSON_TYPE = /^(application\/json|[^/]+\/[^/]+\+json)$/
const TEXT_TYPE = /^(text\/.+|application\/xml|[^/]+\/[^/]+\+xml)$/
/** These have no end to wait for, so they are given as they come. */
const STREAM_TYPE = /^(text\/event-stream|application\/(x-ndjson|ndjson|jsonl))$/

const typeOf = (response: Response) =>
  (response.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase()

/**
 * How the body of a failure is read. A call that asks for a file is refused with JSON or a text, which
 * is read as what it is.
 */
export function ofFailure(response: Response, options: ParseOptions): ParseOptions {
  const { responseType, ...byType } = options
  if (responseType === undefined || responseType === 'json' || responseType === 'text') return options
  const type = typeOf(response)
  const said = !STREAM_TYPE.test(type) && (JSON_TYPE.test(type) || TEXT_TYPE.test(type))
  return said ? byType : options
}

/** Reading the body failed: the time limit or the network. An abort by the caller stays as it is. */
export function failureOf(error: unknown, request: Request, response?: Response): unknown {
  if (request.signal.aborted || error instanceof GetbyError) return error
  const kind = (error as { name?: unknown } | undefined)?.name === 'TimeoutError' ? 'timeout' : 'network'
  return new GetbyError(kind, request, { response, cause: error })
}

/** The value of an answer. Rejects with a `GetbyError` when the body cannot be read or parsed. */
export async function parseAnswer(
  response: Response,
  request: Request,
  options: ParseOptions,
): Promise<unknown> {
  const { parseJson = JSON.parse } = options
  if (request.method === 'HEAD' || response.status === 204 || response.status === 205) return undefined
  const type = typeOf(response)
  const as =
    options.responseType ??
    (STREAM_TYPE.test(type)
      ? 'stream'
      : JSON_TYPE.test(type)
        ? 'json'
        : TEXT_TYPE.test(type)
          ? 'text'
          : 'blob')
  if (as === 'stream') return response.body ?? undefined

  let read: string | Blob | ArrayBuffer
  try {
    if (as === 'blob') read = await response.blob()
    else if (as === 'arrayBuffer') read = await response.arrayBuffer()
    else read = await response.text()
  } catch (error) {
    throw failureOf(error, request, response)
  }
  // An answer that says nothing about itself and holds nothing, as a 201 often does.
  if (!options.responseType && !type && (read as Blob).size === 0) return undefined
  if (as !== 'json') return read
  // Such as an answer that was cut off. Only where the app says that JSON comes, and never for a
  // write, as APIs answer one with nothing.
  const missing = read === '' && response.ok && request.method === 'GET' && options.responseType === 'json'
  if (read === '' && !missing) return undefined
  try {
    if (missing) throw new SyntaxError('The body is empty')
    return parseJson(read as string)
  } catch (error) {
    throw new GetbyError('parse', request, { response, data: read, cause: error })
  }
}
