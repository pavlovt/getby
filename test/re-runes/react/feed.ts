import { useKeepPrevious } from '@re-runes/react'
import { feeds } from './feed.rune.js'

/** The list for what the component is given. `note` gets what it shows. */
export function Feed({ status, note }: { status: string; note(now: unknown): void }) {
  const feed = useKeepPrevious(feeds.of(status))
  note([feed.current?.flat(), feed.previous])
  return null
}
