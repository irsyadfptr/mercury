// Dev-server-only proxy for US stocks and ETFs (Yahoo Finance).
// `apply: 'serve'` keeps this middleware out of `vite build`; production builds use VITE_IDX_API_URL (Cloudflare Worker).
import type { Plugin } from 'vite'
import { handleIdxRequest } from './worker/idx-proxy.ts'

export function usPlugin(): Plugin {
  return {
    name: 'mercury-us',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        if (!req.url?.startsWith('/api/us/')) return next()
        const response = await handleIdxRequest(new Request(`http://localhost${req.url}`, { method: req.method }))
        res.statusCode = response.status
        response.headers.forEach((value, key) => res.setHeader(key, value))
        res.end(await response.text())
      })
    },
  }
}
