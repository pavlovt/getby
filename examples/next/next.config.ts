import type { NextConfig } from 'next'

// Also for a run by hand. The browser test and CI set it in the environment too.
process.env.NEXT_TELEMETRY_DISABLED = '1'

const config: NextConfig = {
  // Node loads the API as it is, as in the other apps: it is not a part of this one.
  serverExternalPackages: ['example-api'],
  // `pnpm typecheck` checks the types, with the compiler of the workspace.
  typescript: { ignoreBuildErrors: true },
}

export default config
