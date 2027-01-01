'use client'

import { GetbyProvider } from 'getby.js/react'
import type { ReactNode } from 'react'
import { api } from '../lib/api.ts'

/** A client cannot be a prop of a Client Component, so the provider is given it here. */
export function Providers({ children }: { children: ReactNode }) {
  return <GetbyProvider client={api}>{children}</GetbyProvider>
}
