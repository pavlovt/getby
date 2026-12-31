'use client'

import { ToriokiProvider } from 'getby.js/react'
import type { ReactNode } from 'react'
import { api } from '../lib/api.ts'

/** A client cannot be a prop of a Client Component, so the provider is given it here. */
export function Providers({ children }: { children: ReactNode }) {
  return <ToriokiProvider client={api}>{children}</ToriokiProvider>
}
