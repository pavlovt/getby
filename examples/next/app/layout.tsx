import { Hydrate } from 'getby.js/react'
import type { ReactNode } from 'react'
import { optional } from '../lib/api.ts'
import { serverApi } from '../lib/server.ts'
import { Providers } from './providers.tsx'
import { Shell } from './shell.tsx'

export const metadata = { title: 'torioki in Next.js' }

export default async function RootLayout({ children }: { children: ReactNode }) {
  // Who is signed in, asked with the visitor's cookies. A `401` is nobody.
  const api = serverApi()
  await optional(api('/api/me'))
  return (
    <html lang="en">
      <body>
        <Providers>
          <Hydrate data={api.dehydrate()}>
            <Shell>{children}</Shell>
          </Hydrate>
        </Providers>
      </body>
    </html>
  )
}
