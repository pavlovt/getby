'use client'

import { useAction, useQuery } from 'getby.js/react'
import { type ReactNode, useEffect, useState } from 'react'
import { api, type Visitor } from '../lib/api.ts'

/** Who is signed in, around every page. */
export function Shell({ children }: { children: ReactNode }) {
  // A `401` is a failure: nobody is signed in. The answer before stays beside it, so the error is asked first.
  const me = useQuery<Visitor>(api, '/api/me')
  const user = me.error ? undefined : me.current

  // The HTML of the server can be read before it can be used.
  const [taken, setTaken] = useState(false)
  useEffect(() => setTaken(true), [])

  // A visitor who comes or goes sees nothing of the one before: everything is dropped, and `me` asks again.
  const signIn = useAction(api, async (name: string) => {
    await api.post('/api/sign-in', { name })
    await api.invalidate()
  })
  const signOut = useAction(api, async () => {
    await api.post('/api/sign-out')
    await api.invalidate()
  })

  return (
    <main data-ready={taken && (me.current !== undefined || me.error !== undefined)}>
      {user ? (
        <>
          <header>
            <span>Signed in as {user.name}</span>{' '}
            <button type="button" disabled={signOut.pending} onClick={() => signOut.run()}>
              Sign out
            </button>
          </header>
          {children}
        </>
      ) : (
        <form
          onSubmit={(event) => {
            event.preventDefault()
            void signIn.run(String(new FormData(event.currentTarget).get('name')))
          }}
        >
          <label>
            Name <input name="name" required />
          </label>{' '}
          <button type="submit" disabled={signIn.pending}>
            Sign in
          </button>
        </form>
      )}
    </main>
  )
}
