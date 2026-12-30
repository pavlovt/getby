'use client'

import type { ReactNode } from 'react'
import { ToriokiProvider } from 'getby.js/react'
import { api } from '../lib/api.ts'

/** A client cannot be a prop of a Client Component, so the provider is given it here. */
export function Providers({ children }: { children: ReactNode }) {
  return <ToriokiProvider client={api}>{children}</ToriokiProvider>
}
