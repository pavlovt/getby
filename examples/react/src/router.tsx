/** The address of the page as state, and links that change it without loading the page again. */
import { type ReactNode, useSyncExternalStore } from 'react'

const listeners = new Set<() => void>()
addEventListener('popstate', () => {
  for (const listener of listeners) listener()
})

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export const usePath = (): string => useSyncExternalStore(subscribe, () => location.pathname)

export function Link({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      href={href}
      onClick={(event) => {
        event.preventDefault()
        // The cache is kept: the page is not loaded again.
        history.pushState(null, '', href)
        for (const listener of listeners) listener()
      }}
    >
      {children}
    </a>
  )
}
