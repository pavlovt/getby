import type { Environment } from 'vitest/runtime'

/**
 * Node, with the test files transformed as for a browser. Vitest transforms for Node as for a
 * server, and the Svelte compiler then leaves every `$effect` out.
 */
const environment: Environment = {
  name: 'node-client',
  viteEnvironment: 'client',
  setup: () => ({ teardown() {} }),
}

export default environment
