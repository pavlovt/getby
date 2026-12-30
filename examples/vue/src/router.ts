/** The address of the page as state, changed without loading the page again. */
import { ref } from 'vue'

export const path = ref(location.pathname)

addEventListener('popstate', () => {
  path.value = location.pathname
})

export function go(href: string): void {
  // The cache is kept: the page is not loaded again.
  history.pushState(null, '', href)
  path.value = href
}
