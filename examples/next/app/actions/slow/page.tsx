import { cookies } from 'next/headers'
import { ActionsPage } from '../form.tsx'

/** Takes long to render again after an action, as a page with a slow query does. */
export default async function Page() {
  const jar = await cookies()
  if (jar.getAll().some(({ name }) => name.startsWith('torioki-drops-'))) {
    await new Promise((resolve) => setTimeout(resolve, 12_000))
  }
  return <ActionsPage />
}
