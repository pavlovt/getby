/** Runs the Worker in workerd, with the API answered here: no network and no account. */
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { convertV4MiniflareOptions, Miniflare, Response } from 'miniflare'

const { outputFiles } = await build({
  entryPoints: [new URL('./src/worker.ts', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')],
  bundle: true,
  format: 'esm',
  write: false,
})

let n = 0
const hosts = new Set<string>()
const worker = new Miniflare(
  convertV4MiniflareOptions({
    modules: true,
    script: outputFiles[0]!.text,
    compatibilityDate: '2026-12-01',
    outboundService: async (request) => {
      hosts.add(new URL(request.url).host)
      await new Promise((resolve) => setTimeout(resolve, 100))
      return new Response(JSON.stringify({ n: ++n }), { headers: { 'content-type': 'application/json' } })
    },
  }),
)

const ask = async (path: string) => {
  const response = await worker.dispatchFetch(`http://worker${path}`, {
    signal: AbortSignal.timeout(5000),
  })
  return (await response.json()) as { n?: number; cached?: boolean; error?: string }
}

try {
  // Two requests at once for one URL: the second must not wait on the request of the first, which
  // workerd does not allow. Then what is kept answers later requests.
  const together = await Promise.all([ask('/a'), ask('/a'), ask('/a')])
  for (const answer of together) assert.equal(answer.error, undefined, answer.error)
  const later = await ask('/a')
  assert.equal(later.cached, true)
  assert.equal(later.error, undefined)
  // And another URL after that.
  assert.equal((await ask('/b')).error, undefined)
  // A path that is not on the list is not asked for, and none leads to another host.
  for (const path of ['//attacker.example/x', '/admin']) {
    assert.equal((await ask(path)).error, 'There is no such path.')
  }
  assert.equal(n, 2)
  assert.deepEqual([...hosts], ['api.example.com'])
  console.log('workers: ok', together, later)
} finally {
  await worker.dispose()
}
