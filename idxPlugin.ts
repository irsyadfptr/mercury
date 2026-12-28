// Dev-server-only endpoints that proxy IDX data from fzn0x/idx's hosted API (no CLI required).
// `apply: 'serve'` keeps this middleware out of `vite build`; production builds use VITE_IDX_API_URL (Cloudflare Worker).
import type { Plugin } from 'vite'
import { handleIdxRequest } from './worker/idx-proxy.ts'

export function idxPlugin(): Plugin {
  return {
    name: 'mercury-idx',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        if (!req.url?.startsWith('/api/idx/')) return next()
        const response = await handleIdxRequest(new Request(`http://localhost${req.url}`, { method: req.method }), {
          upstream: process.env.IDX_API_UPSTREAM,
        })
        res.statusCode = response.status
        response.headers.forEach((value, key) => res.setHeader(key, value))
        res.end(await response.text())
      })
    },
  }
}
