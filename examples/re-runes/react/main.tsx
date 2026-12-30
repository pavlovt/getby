import { createRoot } from 'react-dom/client'
import { Todos } from './app.tsx'

export function start(element: Element) {
  const root = createRoot(element)
  root.render(<Todos />)
  return () => root.unmount()
}
