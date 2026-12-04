import { createRouter as createTanStackRouter } from '@tanstack/react-router'
import { createIsomorphicFn } from '@tanstack/react-start'
import { getRequestHeader } from '@tanstack/react-start/server'

import { installBackLayers } from './lib/back-layer'
import { installFieldBoxFocus } from './lib/field-box'
import { keepTabsFirst } from './lib/go-to-tab'
import { installHostDiag } from './lib/host-diag'
import { installPageToasts } from './lib/page-toasts'
import { restoresScroll, transitionTypes } from './lib/view-transition'
import { routeTree } from './route-tree'
import { CSP_NONCE_HEADER } from './security-headers'

// The per-request CSP nonce (server.ts withCspNonce) for every inline script
// SSR emits (ScriptOnce, <Scripts>, stream chunks). The client reads it back
// from a server-rendered script so hydration renders the same attribute.
const cspNonce = createIsomorphicFn()
  .server(() => getRequestHeader(CSP_NONCE_HEADER as never) || undefined)
  .client(
    () =>
      document.querySelector<HTMLScriptElement>('script[nonce]')?.nonce ||
      undefined,
  )

export function getRouter() {
  const router = createTanStackRouter({
    routeTree,
    scrollRestoration: ({ location }) => restoresScroll(location.pathname),
    // the console column scrolls every page but a chat: a new page starts at
    // its top. Without this the router copied the previous page's offset
    // onto a location it had no entry for — 我的 opened at its foot after a
    // scrolled session list. Back still restores the entry's own offset.
    scrollToTopSelectors: ['.vt-page'],
    defaultPreload: 'intent',
    defaultPreloadStaleTime: 0,
    defaultViewTransition: { types: transitionTypes },
    ssr: { nonce: cspNonce() },
  })
  keepTabsFirst(router)
  installBackLayers(router)
  installHostDiag(router)
  installPageToasts(router)
  installFieldBoxFocus()

  return router
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof getRouter>
  }
}
