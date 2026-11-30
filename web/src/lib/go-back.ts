// A page's back control always goes to its declared parent. Browser history
// may instead contain another tab, sibling page, or an external entry.
import { useRouter } from '@tanstack/react-router'
import type { NavigateOptions } from '@tanstack/react-router'
import { trace } from './client-trace'

export function useGoBack(fallback: NavigateOptions) {
  const router = useRouter()
  return () => {
    trace('nav-parent', {
      from: router.state.location.pathname,
      to: fallback.to ?? fallback.href,
    })
    void router.navigate({ ...fallback, replace: true })
  }
}
