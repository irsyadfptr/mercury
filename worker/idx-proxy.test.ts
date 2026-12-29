import { beforeEach, describe, expect, it } from 'vitest'
import { clearIdxCache, handleIdxRequest } from './idx-proxy.ts'

const mockFetch = (routes: Record<string, { status?: number; body: unknown }>) => {
  const calls: string[] = []
  const fn: typeof fetch = async (input) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    calls.push(url)
    const hit = routes[url]
    if (!hit) return new Response(JSON.stringify({ error: 'unexpected' }), { status: 404 })
    return new Response(typeof hit.body === 'string' ? hit.body : JSON.stringify(hit.body), {
      status: hit.status ?? 200,
      headers: { 'Content-Type': 'application/json' },
    })
  }
  return { fn, calls }
}

describe('idx-proxy', () => {
  beforeEach(() => clearIdxCache())

  it('answers OPTIONS preflight with CORS headers', async () => {
    const res = await handleIdxRequest(new Request('https://proxy.example/api/idx/history?symbol=BBCA', { method: 'OPTIONS' }))
    expect(res.status).toBe(204)
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*')
    expect(res.headers.get('Access-Control-Allow-Methods')).toContain('GET')
  })

  it('rejects invalid symbols and screens', async () => {
    const badSym = await handleIdxRequest(new Request('https://proxy.example/api/idx/history?symbol=bad'))
    expect(badSym.status).toBe(400)
    expect(await badSym.json()).toEqual({ error: 'bad-symbol' })

    const jkseFund = await handleIdxRequest(new Request('https://proxy.example/api/idx/fundamentals?symbol=%5EJKSE'))
    expect(jkseFund.status).toBe(400)
    expect(await jkseFund.json()).toEqual({ error: 'bad-symbol' })

    const badScreen = await handleIdxRequest(new Request('https://proxy.example/api/idx/screen?screen=hack'))
    expect(badScreen.status).toBe(400)
    expect(await badScreen.json()).toEqual({ error: 'bad-screen' })
  })

  it('proxies daily history and caches per WIB stamp', async () => {
    const payload = { data: { symbol: 'BBCA', candles: [] } }
    const { fn, calls } = mockFetch({
      'https://upstream.test/api/history?symbol=BBCA&period=5y&interval=1d': { body: payload },
    })
    const req = () => new Request('https://proxy.example/api/idx/history?symbol=BBCA')

    const res1 = await handleIdxRequest(req(), { upstream: 'https://upstream.test', fetch: fn })
    expect(res1.status).toBe(200)
    expect(res1.headers.get('Access-Control-Allow-Origin')).toBe('*')
    expect(await res1.json()).toEqual(payload)

    const res2 = await handleIdxRequest(req(), { upstream: 'https://upstream.test', fetch: fn })
    expect(res2.status).toBe(200)
    expect(calls).toHaveLength(1)
  })

  it('proxies hourly history to period=1y&interval=1h', async () => {
    const payload = { data: { symbol: '^JKSE', candles: [] } }
    const { fn, calls } = mockFetch({
      'https://upstream.test/api/history?symbol=%5EJKSE&period=1y&interval=1h': { body: payload },
    })
    const res = await handleIdxRequest(new Request('https://proxy.example/api/idx/history1h?symbol=%5EJKSE'), {
      upstream: 'https://upstream.test',
      fetch: fn,
    })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual(payload)
    expect(calls).toHaveLength(1)
  })

  it('combines fundamentals and dividends, allowing missing dividends', async () => {
    const fund = { data: { symbol: 'PTBA' } }
    const { fn } = mockFetch({
      'https://upstream.test/api/fundamental?symbol=PTBA': { body: fund },
      'https://upstream.test/api/dividends?symbol=PTBA': { status: 404, body: { error: 'not_found' } },
    })
    const res = await handleIdxRequest(new Request('https://proxy.example/api/idx/fundamentals?symbol=PTBA'), {
      upstream: 'https://upstream.test',
      fetch: fn,
    })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ fundamentals: fund, dividends: null })
  })

  it('proxies fixed screen filters with max_fundamentals=40', async () => {
    const payload = { data: { universe: 955, rows: [] } }
    const { fn, calls } = mockFetch({
      'https://upstream.test/api/screen?limit=0&max_fundamentals=40&filter=roe%3E15%2Cde%3C1': { body: payload },
    })
    const res = await handleIdxRequest(new Request('https://proxy.example/api/idx/screen?screen=quality'), {
      upstream: 'https://upstream.test',
      fetch: fn,
    })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual(payload)
    expect(calls).toHaveLength(1)
  })

  it('maps upstream 404 and 500 errors cleanly', async () => {
    const { fn } = mockFetch({
      'https://upstream.test/api/history?symbol=ZZZZ&period=5y&interval=1d': { status: 404, body: {} },
      'https://upstream.test/api/history?symbol=AAAA&period=5y&interval=1d': { status: 503, body: {} },
    })
    const r404 = await handleIdxRequest(new Request('https://proxy.example/api/idx/history?symbol=ZZZZ'), {
      upstream: 'https://upstream.test',
      fetch: fn,
    })
    expect(r404.status).toBe(404)
    expect(await r404.json()).toEqual({ error: 'not-found' })

    const r502 = await handleIdxRequest(new Request('https://proxy.example/api/idx/history?symbol=AAAA'), {
      upstream: 'https://upstream.test',
      fetch: fn,
    })
    expect(r502.status).toBe(502)
    expect(await r502.json()).toEqual({ error: 'idx-failed', code: 503 })
  })

  it('proxies US Yahoo chart requests and validates symbol & kind', async () => {
    const bad = await handleIdxRequest(new Request('https://proxy.example/api/us/chart?symbol=AAPL&kind=hack'))
    expect(bad.status).toBe(400)

    const payload = { chart: { result: [{ meta: { symbol: 'AAPL', regularMarketPrice: 250 } }] } }
    const { fn, calls } = mockFetch({
      'https://query1.finance.yahoo.com/v8/finance/chart/AAPL?range=5d&interval=1d&includePrePost=false': { body: payload },
    })
    const res = await handleIdxRequest(new Request('https://proxy.example/api/us/chart?symbol=AAPL&kind=quote'), { fetch: fn })
    expect(res.status).toBe(200)
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*')
    expect(await res.json()).toEqual(payload)
    expect(calls).toHaveLength(1)
  })

  it('rejects invalid symbols and ^JKSE on /api/idx/intel', async () => {
    const bad = await handleIdxRequest(new Request('https://proxy.example/api/idx/intel?symbol=bad'))
    expect(bad.status).toBe(400)
    expect(await bad.json()).toEqual({ error: 'bad-symbol' })

    const jkse = await handleIdxRequest(new Request('https://proxy.example/api/idx/intel?symbol=%5EJKSE'))
    expect(jkse.status).toBe(400)
    expect(await jkse.json()).toEqual({ error: 'bad-symbol' })
  })

  it('fetches intel endpoints in parallel, tolerates partial failures, and caches when any succeeds', async () => {
    const actions = { schema: 'idx.actions.v1', data: { actions: [], meetings: [] } }
    const news = { schema: 'idx.news.v1', data: { items: [{ title: 'BBCA headline', url: 'https://example.com' }] } }
    const { fn, calls } = mockFetch({
      'https://upstream.test/api/actions?symbol=BBCA': { body: actions },
      'https://upstream.test/api/foreign?symbol=BBCA&days=10': { status: 502, body: { error: 'ipot down' } },
      'https://upstream.test/api/bandar?symbol=BBCA': { status: 504, body: { error: 'timeout' } },
      'https://upstream.test/api/news?symbol=BBCA&limit=5': { body: news },
    })
    const req = () => new Request('https://proxy.example/api/idx/intel?symbol=BBCA')

    const res1 = await handleIdxRequest(req(), { upstream: 'https://upstream.test', fetch: fn })
    expect(res1.status).toBe(200)
    expect(await res1.json()).toEqual({ actions, foreign: null, bandar: null, news })
    expect(calls).toHaveLength(4)

    // Cached on second request
    const res2 = await handleIdxRequest(req(), { upstream: 'https://upstream.test', fetch: fn })
    expect(res2.status).toBe(200)
    expect(calls).toHaveLength(4)
  })

  it('returns all-null 200 without caching when all intel endpoints fail', async () => {
    let attempts = 0
    const fn: typeof fetch = async () => {
      attempts++
      throw new Error('network error')
    }
    const req = () => new Request('https://proxy.example/api/idx/intel?symbol=BBRI')

    const res1 = await handleIdxRequest(req(), { upstream: 'https://upstream.test', fetch: fn })
    expect(res1.status).toBe(200)
    expect(res1.headers.get('Cache-Control')).toBe('no-store')
    expect(await res1.json()).toEqual({ actions: null, foreign: null, bandar: null, news: null })
    expect(attempts).toBe(4)

    // Not cached: second request hits upstream again
    const res2 = await handleIdxRequest(req(), { upstream: 'https://upstream.test', fetch: fn })
    expect(res2.status).toBe(200)
    expect(attempts).toBe(8)
  })

  it('rejects HTTP 200 HTML upstream responses with 502 and does not cache them', async () => {
    let attempts = 0
    const fn: typeof fetch = async () => {
      attempts++
      return new Response('<html>Cloudflare challenge</html>', { status: 200, headers: { 'Content-Type': 'text/html' } })
    }
    const req = () => new Request('https://proxy.example/api/idx/history?symbol=BBCA')
    const r1 = await handleIdxRequest(req(), { upstream: 'https://upstream.test', fetch: fn })
    expect(r1.status).toBe(502)
    const r2 = await handleIdxRequest(req(), { upstream: 'https://upstream.test', fetch: fn })
    expect(r2.status).toBe(502)
    expect(attempts).toBe(2)
  })
})
