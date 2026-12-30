/**
 * A server in memory for the scripts, given to torioki as its `fetch`: no network is used.
 * `asked` is every request that reached it.
 */
export function fakeServer(answer: (request: Request) => Response | Promise<Response>) {
  const asked: string[] = []
  const fetch = async (request: Request, init?: RequestInit) => {
    const url = new URL(request.url)
    asked.push(`${request.method} ${url.pathname}${url.search}`)
    // As the real fetch, it rejects when the signal aborts: that is how a time limit ends a request.
    const signal = init?.signal ?? request.signal
    return Promise.race([
      answer(request),
      new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason))),
    ])
  }
  return { fetch, asked }
}

export const baseURL = 'https://api.example.com'
