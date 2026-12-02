import { createRouter as createTanStackRouter } from '@tanstack/react-router'
import { createIsomorphicFn } from '@tanstack/react-start'
import { getRequestHeader } from '@tanstack/react-start/server'

import { installBackLayers } from './lib/back-layer'
import { keepTabsFirst } from './lib/go-to-tab'
import { installHostDiag } from './lib/host-diag'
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
    defaultPreload: 'intent',
    defaultPreloadStaleTime: 0,
    defaultViewTransition: { types: transitionTypes },
    ssr: { nonce: cspNonce() },
  })
  keepTabsFirst(router)
  installBackLayers(router)
  installHostDiag(router)

  return router
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof getRouter>
  }
}
