import { connection } from 'next/server'
import { Todos } from '../form.tsx'

/** A page that takes long to render. */
export default async function Page() {
  await connection()
  await new Promise((resolve) => setTimeout(resolve, 12_000))
  return (
    <>
      <h1>Added</h1>
      <Todos />
    </>
  )
}
