import { lazy, Suspense, useSyncExternalStore } from 'react'
import { Shell } from '@/components/Shell'
import { Dashboard } from '@/pages/Dashboard/Dashboard'
import { legacyHash, parseRoute } from '@/routes'
import type { Route } from '@/types'

// Route-level code splitting keeps the initial PWA bundle lean on mobile; each page chunk caches on first visit.
const Market = lazy(() => import('@/pages/Market/Market').then((m) => ({ default: m.Market })))
const Cashflow = lazy(() => import('@/pages/Cashflow/Cashflow').then((m) => ({ default: m.Cashflow })))
const Settings = lazy(() => import('@/pages/Settings/Settings').then((m) => ({ default: m.Settings })))
const QuickAdd = lazy(() => import('@/pages/QuickAdd/QuickAdd').then((m) => ({ default: m.QuickAdd })))

// shortcut: hash routing (#/crypto) is enough for a handful of pages and static hosting; switch to a router if pages need params.
const subscribe = (onChange: () => void) => {
  window.addEventListener('hashchange', onChange)
  return () => window.removeEventListener('hashchange', onChange)
}
const currentRoute = (): Route => {
  // An old link (#/scanner, #/journal …) is rewritten in place, so Back doesn't bounce through it.
  const moved = legacyHash(location.hash)
  if (moved) history.replaceState(null, '', moved)
  return parseRoute(location.hash)
}

export default function App() {
  const route = useSyncExternalStore(subscribe, currentRoute)
  // Quick add is a phone screen: no app chrome, just the entry flow.
  if (route === 'add') {
    return (
      <Suspense fallback={null}>
        <QuickAdd />
      </Suspense>
    )
  }
  return (
    <Shell route={route}>
      <Suspense fallback={null}>
        {route === 'home' && <Dashboard />}
        {(route === 'crypto' || route === 'stocks' || route === 'funds') && <Market key={route} market={route} />}
        {route === 'cashflow' && <Cashflow />}
        {route === 'settings' && <Settings />}
      </Suspense>
    </Shell>
  )
}
