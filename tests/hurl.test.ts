// Listen: i don't have time to say all ehat i did here with comments, just know i made important updates
// What i did is: A properly mocked fetch test suite that guarantees hurl actually behaves as advertised.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import hurl, { HurlError, createInstance, clearCache, invalidateCache } from '../src/index'

// FIX: Added a helper to easily mock fetch responses for robust testing
const fetchMock = vi.fn()
globalThis.fetch = fetchMock as any

function mockResponse(data: any, status = 200, contentType = 'application/json') {
  return Promise.resolve({
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? 'OK' : 'Error',
    headers: new Headers({ 'content-type': contentType, 'content-length': '100' }),
    json: () => Promise.resolve(data),
    text: () => Promise.resolve(typeof data === 'string' ? data : JSON.stringify(data)),
  } as unknown as Response)
}

describe('hurl', () => {
  // FIX: Reset fetch mocks, cache, and defaults before every test to ensure isolation
  beforeEach(() => {
    fetchMock.mockReset()
    clearCache()
    hurl.defaults.reset()
    hurl.interceptors.request.clear()
    hurl.interceptors.response.clear()
    hurl.interceptors.error.clear()
  })

  // your original stuff

  it('exports default instance', () => {
    expect(hurl).toBeDefined()
  })

  it('has all HTTP methods', () => {
    expect(typeof hurl.get).toBe('function')
    expect(typeof hurl.post).toBe('function')
    expect(typeof hurl.put).toBe('function')
    expect(typeof hurl.patch).toBe('function')
    expect(typeof hurl.delete).toBe('function')
    expect(typeof hurl.head).toBe('function')
    expect(typeof hurl.options).toBe('function')
    expect(typeof hurl.request).toBe('function')
    expect(typeof hurl.all).toBe('function')
  })

  it('has defaults API', () => {
    expect(typeof hurl.defaults.set).toBe('function')
    expect(typeof hurl.defaults.get).toBe('function')
    expect(typeof hurl.defaults.reset).toBe('function')
  })

  it('has interceptors API', () => {
    expect(typeof hurl.interceptors.request.use).toBe('function')
    expect(typeof hurl.interceptors.response.use).toBe('function')
    expect(typeof hurl.interceptors.error.use).toBe('function')
  })

  it('can set and get defaults', () => {
    hurl.defaults.set({ baseUrl: 'https://api.example.com', timeout: 5000 })
    const defaults = hurl.defaults.get()
    expect(defaults.baseUrl).toBe('https://api.example.com')
    expect(defaults.timeout).toBe(5000)
    hurl.defaults.reset()
  })

  it('can create isolated instance', () => {
    const api = hurl.create({ baseUrl: 'https://api.example.com' })
    expect(api.defaults.get().baseUrl).toBe('https://api.example.com')
    expect(hurl.defaults.get().baseUrl).toBeUndefined()
  })

  it('interceptor returns removal function', () => {
    const remove = hurl.interceptors.request.use((url, opts) => ({ url, options: opts }))
    expect(typeof remove).toBe('function')
    remove()
  })

  it('exports HurlError class', () => {
    expect(HurlError).toBeDefined()
    const err = new HurlError({ message: 'test', type: 'HTTP_ERROR', requestId: '123' })
    expect(err.type).toBe('HTTP_ERROR')
    expect(err.requestId).toBe('123')
    expect(err instanceof Error).toBe(true)
  })

  it('exports createInstance', () => {
    expect(typeof createInstance).toBe('function')
  })

  it('exports clearCache', () => {
    expect(typeof clearCache).toBe('function')
    expect(() => clearCache()).not.toThrow()
  })

  // my updates here

  it('makes a successful GET request and parses JSON', async () => {
    fetchMock.mockReturnValueOnce(mockResponse({ success: true }))
    const res = await hurl.get('https://api.example.com/data')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(res.data).toEqual({ success: true })
    expect(res.status).toBe(200)
  })

  it('throws a HurlError on 4xx/5xx HTTP errors', async () => {
    // FIX: Swapped mockReturnValueOnce to mockReturnValue because hurl.get is called TWICE in this test block.
    // If it was only Once, the second call returns undefined and crashes internally as a NETWORK_ERROR.
    fetchMock.mockReturnValue(mockResponse({ error: 'Not Found' }, 404))
    
    await expect(hurl.get('https://api.example.com/404')).rejects.toThrowError(HurlError)
    
    try {
      await hurl.get('https://api.example.com/404')
    } catch (err: any) {
      expect(err.type).toBe('HTTP_ERROR')
      expect(err.status).toBe(404)
      expect(err.data).toEqual({ error: 'Not Found' })
    }
  })

  it('retries requests on failure based on retry config', async () => {
    // Fail twice, succeed on the third try
    fetchMock
      .mockReturnValueOnce(mockResponse('Error', 500))
      .mockReturnValueOnce(mockResponse('Error', 500))
      .mockReturnValueOnce(mockResponse({ success: true }, 200))

    const res = await hurl.get('https://api.example.com/retry', {
      retry: { count: 3, delay: 10, backoff: 'linear' }
    })

    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(res.data).toEqual({ success: true })
  })

  it('caches GET requests and serves them from memory', async () => {
    fetchMock.mockReturnValueOnce(mockResponse({ cached: true }))

    // First request hits the network
    const res1 = await hurl.get('https://api.example.com/cache', { cache: { ttl: 5000 } })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(res1.fromCache).toBe(false)

    // Second request should hit the cache
    const res2 = await hurl.get('https://api.example.com/cache', { cache: { ttl: 5000 } })
    expect(fetchMock).toHaveBeenCalledTimes(1) // Still 1!
    expect(res2.fromCache).toBe(true)
    expect(res2.data).toEqual({ cached: true })
  })

  it('deduplicates simultaneous GET requests', async () => {
    fetchMock.mockImplementationOnce(() => 
      new Promise(resolve => setTimeout(() => resolve(mockResponse({ dedup: true })), 50))
    )

    const [res1, res2] = await Promise.all([
      hurl.get('https://api.example.com/dedup', { deduplicate: true }),
      hurl.get('https://api.example.com/dedup', { deduplicate: true })
    ])

    expect(fetchMock).toHaveBeenCalledTimes(1) // Only one network call was made
    expect(res1.data).toEqual({ dedup: true })
    expect(res2.data).toEqual({ dedup: true })
  })

  it('runs interceptors in order', async () => {
    fetchMock.mockReturnValueOnce(mockResponse({ original: true }))

    hurl.interceptors.request.use((url, options) => {
      return {
        url,
        options: { ...options, headers: { ...options.headers, 'X-Injected': 'true' } }
      }
    })

    hurl.interceptors.response.use((response) => {
      response.data = { modified: true }
      return response
    })

    const res = await hurl.get('https://api.example.com/intercept')
    const fetchArgs = fetchMock.mock.calls[0]
    expect(fetchArgs[1].headers['X-Injected']).toBe('true')
    expect(res.data).toEqual({ modified: true })
  })
  it('error interceptor can recover from a HurlError and return a response', async () => {
    fetchMock.mockReturnValueOnce(mockResponse({ error: 'Server Error' }, 500))

    hurl.interceptors.error.use((err) => {
      // Recover from 500 by returning a fallback response
      if (err.status === 500) {
        return {
          data: { fallback: true },
          status: 200,
          statusText: 'OK',
          headers: {},
          requestId: err.requestId,
          timing: { start: 0, end: 0, duration: 0 },
          fromCache: false,
        }
      }
      return err
    })

    const res = await hurl.get('https://api.example.com/error-intercept')
    expect(res.data).toEqual({ fallback: true })
    expect(res.status).toBe(200)
  })

  it('error interceptor re-throws if it returns a HurlError', async () => {
    fetchMock.mockReturnValueOnce(mockResponse({ error: 'Not Found' }, 404))

    hurl.interceptors.error.use((err) => {
      // Just return the error unchanged — should still throw
      return err
    })

    await expect(hurl.get('https://api.example.com/rethrow')).rejects.toThrowError(HurlError)
  })

  it('extend() inherits parent interceptors', async () => {
    fetchMock.mockReturnValueOnce(mockResponse({ data: true }))

    hurl.interceptors.request.use((url, options) => ({
      url,
      options: { ...options, headers: { ...options.headers, 'X-Parent': 'true' } }
    }))

    const child = hurl.extend({ baseUrl: 'https://api.example.com' })
    await child.get('/data')

    const fetchArgs = fetchMock.mock.calls[0]
    expect(fetchArgs[1].headers['X-Parent']).toBe('true')
  })

  it('create() does NOT inherit parent interceptors', async () => {
    fetchMock.mockReturnValueOnce(mockResponse({ data: true }))

    hurl.interceptors.request.use((url, options) => ({
      url,
      options: { ...options, headers: { ...options.headers, 'X-Parent': 'true' } }
    }))

    const isolated = hurl.create({ baseUrl: 'https://api.example.com' })
    await isolated.get('/data')

    const fetchArgs = fetchMock.mock.calls[0]
    expect(fetchArgs[1].headers['X-Parent']).toBeUndefined()
  })
})


// ---------------------------------------------------------------------------
// Fetch passthrough options, upload progress, identity-aware cache, INVALID_URL
// ---------------------------------------------------------------------------
describe('hurl (patches)', () => {
  const U = 'http://api.test/users'
  const lastInit = (i = 0) => fetchMock.mock.calls[i][1] as any

  beforeEach(() => {
    fetchMock.mockReset()
    clearCache()
    hurl.defaults.reset()
    hurl.interceptors.request.clear()
    hurl.interceptors.response.clear()
    hurl.interceptors.error.clear()
    fetchMock.mockImplementation(() => mockResponse({ n: 1 }))
  })

  describe('fetch passthrough options', () => {
    it('forwards every native option to fetch', async () => {
      await hurl.get(U, {
        credentials: 'include',
        mode: 'cors',
        httpCache: 'no-store',
        referrer: 'http://ref.test/',
        referrerPolicy: 'no-referrer',
        integrity: 'sha256-abc',
        keepalive: true,
        priority: 'high',
      })
      const init = lastInit()
      expect(init.credentials).toBe('include')
      expect(init.mode).toBe('cors')
      expect(init.cache).toBe('no-store')
      expect(init.referrer).toBe('http://ref.test/')
      expect(init.referrerPolicy).toBe('no-referrer')
      expect(init.integrity).toBe('sha256-abc')
      expect(init.keepalive).toBe(true)
      expect(init.priority).toBe('high')
    })

    it('omits options that were not set (no undefined keys)', async () => {
      await hurl.get(U)
      const init = lastInit()
      for (const k of ['credentials', 'mode', 'cache', 'referrer', 'referrerPolicy', 'integrity', 'keepalive', 'priority']) {
        expect(k in init).toBe(false)
      }
    })

    it('per-request value overrides the default; defaults apply otherwise', async () => {
      hurl.defaults.set({ credentials: 'include' })
      await hurl.get(U)
      await hurl.get(U, { credentials: 'omit' })
      expect(lastInit(0).credentials).toBe('include')
      expect(lastInit(1).credentials).toBe('omit')
    })

    it('hurl cache config is NOT forwarded as fetch cache', async () => {
      await hurl.get(U, { cache: { ttl: 1000 } })
      expect('cache' in lastInit()).toBe(false)
    })

    it('credentials / mode are forwarded by sse()', async () => {
      fetchMock.mockImplementation(() =>
        Promise.resolve({ ok: false, status: 500, statusText: 'x', headers: new Headers() } as unknown as Response)
      )
      await new Promise<void>((resolve) => {
        hurl.sse(U, {
          credentials: 'include',
          mode: 'cors',
          referrer: 'http://ref.test/',
          referrerPolicy: 'origin',
          onMessage: () => {},
          onError: () => resolve(),
        })
      })
      const init = lastInit()
      expect(init.credentials).toBe('include')
      expect(init.mode).toBe('cors')
      expect(init.referrer).toBe('http://ref.test/')
      expect(init.referrerPolicy).toBe('origin')
    })
  })

  describe('upload progress', () => {
    async function drain(init: any) {
      const reader = init.body.getReader()
      while (!(await reader.read()).done) { /* consume */ }
    }

    it('sets duplex:half and reports progress for a string body', async () => {
      fetchMock.mockImplementation(async (_u: string, init: any) => { await drain(init); return mockResponse({ ok: true }) })
      const events: any[] = []
      await hurl.post(U, 'x'.repeat(5000), { onUploadProgress: (e) => events.push(e) })
      expect(lastInit().duplex).toBe('half')
      expect(events.at(-1)).toEqual({ loaded: 5000, total: 5000, percent: 100 })
    })

    it('reports progress for a Blob body', async () => {
      fetchMock.mockImplementation(async (_u: string, init: any) => { await drain(init); return mockResponse({ ok: true }) })
      const events: any[] = []
      await hurl.post(U, new Blob([new Uint8Array(7000)]), { onUploadProgress: (e) => events.push(e) })
      expect(events.at(-1)).toEqual({ loaded: 7000, total: 7000, percent: 100 })
    })

    it('supports FormData: multipart content-type with boundary, progress reaches 100%', async () => {
      fetchMock.mockImplementation(async (_u: string, init: any) => { await drain(init); return mockResponse({ ok: true }) })
      const form = new FormData()
      form.append('f', new Blob([new Uint8Array(9000)]), 'a.bin')
      const events: any[] = []
      await hurl.post(U, form, { onUploadProgress: (e) => events.push(e) })
      const init = lastInit()
      expect(init.headers['Content-Type']).toMatch(/^multipart\/form-data; boundary=/)
      expect(init.duplex).toBe('half')
      const last = events.at(-1)
      expect(last.loaded).toBe(last.total)
      expect(last.total).toBeGreaterThan(9000)
      expect(last.percent).toBe(100)
    })

    it('FormData: a user-supplied content-type is replaced by the boundary one (no duplicates)', async () => {
      fetchMock.mockImplementation(async (_u: string, init: any) => { await drain(init); return mockResponse({ ok: true }) })
      const form = new FormData(); form.append('k', 'v')
      await hurl.post(U, form, { headers: { 'content-type': 'multipart/form-data' }, onUploadProgress: () => {} })
      const keys = Object.keys(lastInit().headers).filter((k) => k.toLowerCase() === 'content-type')
      expect(keys).toEqual(['Content-Type'])
    })

    it('without onUploadProgress a FormData body is passed through untouched', async () => {
      const form = new FormData(); form.append('k', 'v')
      await hurl.post(U, form)
      expect(lastInit().body).toBe(form)
      expect('duplex' in lastInit()).toBe(false)
    })
  })

  describe('cache / dedupe identity', () => {
    it('different Authorization tokens do not share a cache entry', async () => {
      const a = { auth: { type: 'bearer', token: 'A' } as const, cache: { ttl: 5000 } }
      const b = { auth: { type: 'bearer', token: 'B' } as const, cache: { ttl: 5000 } }
      await hurl.get(U, a)
      const second = await hurl.get(U, b)
      expect(second.fromCache).toBe(false)
      expect(fetchMock).toHaveBeenCalledTimes(2)
      const again = await hurl.get(U, a)
      expect(again.fromCache).toBe(true)
      expect(fetchMock).toHaveBeenCalledTimes(2)
    })

    it('isolation holds across instances (shared store, different auth)', async () => {
      const alice = createInstance({ auth: { type: 'bearer', token: 'ALICE' } })
      const bob = createInstance({ auth: { type: 'bearer', token: 'BOB' } })
      await alice.get(U, { cache: { ttl: 5000 } })
      const r = await bob.get(U, { cache: { ttl: 5000 } })
      expect(r.fromCache).toBe(false)
    })

    it('a custom cache key is still split per identity', async () => {
      await hurl.get(U, { auth: { type: 'bearer', token: 'A' }, cache: { ttl: 5000, key: 'k' } })
      const r = await hurl.get(U, { auth: { type: 'bearer', token: 'B' }, cache: { ttl: 5000, key: 'k' } })
      expect(r.fromCache).toBe(false)
    })

    it('apikey header and Cookie header split the cache', async () => {
      await hurl.get(U, { auth: { type: 'apikey', key: 'x-api-key', value: '1' }, cache: { ttl: 5000 } })
      const k2 = await hurl.get(U, { auth: { type: 'apikey', key: 'x-api-key', value: '2' }, cache: { ttl: 5000 } })
      expect(k2.fromCache).toBe(false)
      await hurl.get(U, { headers: { Cookie: 's=1' }, cache: { ttl: 5000 } })
      const c2 = await hurl.get(U, { headers: { cookie: 's=2' }, cache: { ttl: 5000 } })
      expect(c2.fromCache).toBe(false)
    })

    it('credentials mode splits the cache', async () => {
      await hurl.get(U, { credentials: 'include', cache: { ttl: 5000 } })
      const r = await hurl.get(U, { credentials: 'omit', cache: { ttl: 5000 } })
      expect(r.fromCache).toBe(false)
    })

    it('per-request noise headers (e.g. trace IDs) do NOT defeat caching', async () => {
      await hurl.get(U, { headers: { 'x-trace-id': '1' }, cache: { ttl: 5000 } })
      const r = await hurl.get(U, { headers: { 'x-trace-id': '2' }, cache: { ttl: 5000 } })
      expect(r.fromCache).toBe(true)
      expect(fetchMock).toHaveBeenCalledTimes(1)
    })

    it('invalidateCache(url) removes every identity variant', async () => {
      await hurl.get(U, { auth: { type: 'bearer', token: 'A' }, cache: { ttl: 5000 } })
      await hurl.get(U, { auth: { type: 'bearer', token: 'B' }, cache: { ttl: 5000 } })
      invalidateCache(U)
      const a = await hurl.get(U, { auth: { type: 'bearer', token: 'A' }, cache: { ttl: 5000 } })
      const b = await hurl.get(U, { auth: { type: 'bearer', token: 'B' }, cache: { ttl: 5000 } })
      expect(a.fromCache).toBe(false)
      expect(b.fromCache).toBe(false)
    })

    it('invalidateCache(customKey) removes every identity variant', async () => {
      await hurl.get(U, { auth: { type: 'bearer', token: 'A' }, cache: { ttl: 5000, key: 'all-users' } })
      invalidateCache('all-users')
      const r = await hurl.get(U, { auth: { type: 'bearer', token: 'A' }, cache: { ttl: 5000, key: 'all-users' } })
      expect(r.fromCache).toBe(false)
    })

    it('mutating res.data does not corrupt the cache', async () => {
      const first: any = await hurl.get(U, { cache: { ttl: 5000 } })
      first.data.n = 'MUTATED'
      const second: any = await hurl.get(U, { cache: { ttl: 5000 } })
      expect(second.fromCache).toBe(true)
      expect(second.data).toEqual({ n: 1 })
      second.data.n = 'MUTATED-AGAIN'
      const third: any = await hurl.get(U, { cache: { ttl: 5000 } })
      expect(third.data).toEqual({ n: 1 })
    })

    it('stream:true responses are never cached', async () => {
      await hurl.get(U, { stream: true, cache: { ttl: 5000 } })
      await hurl.get(U, { stream: true, cache: { ttl: 5000 } })
      expect(fetchMock).toHaveBeenCalledTimes(2)
    })

    it('concurrent GETs with different tokens are not deduplicated', async () => {
      await Promise.all([
        hurl.get(U, { deduplicate: true, auth: { type: 'bearer', token: 'A' } }),
        hurl.get(U, { deduplicate: true, auth: { type: 'bearer', token: 'B' } }),
      ])
      expect(fetchMock).toHaveBeenCalledTimes(2)
    })

    it('concurrent GETs with the same token are still deduplicated', async () => {
      await Promise.all([
        hurl.get(U, { deduplicate: true, auth: { type: 'bearer', token: 'A' } }),
        hurl.get(U, { deduplicate: true, auth: { type: 'bearer', token: 'A' } }),
      ])
      expect(fetchMock).toHaveBeenCalledTimes(1)
    })
  })

  describe('INVALID_URL', () => {
    it('baseUrl origin mismatch rejects with a HurlError of type INVALID_URL', async () => {
      hurl.defaults.set({ baseUrl: 'http://api.test' })
      const err: any = await hurl.get('http://other.test/x').catch((e) => e)
      expect(err).toBeInstanceOf(HurlError)
      expect(err.type).toBe('INVALID_URL')
      expect(err.message).toMatch(/does not match baseUrl origin/)
      expect(typeof err.requestId).toBe('string')
      expect(fetchMock).not.toHaveBeenCalled()
    })

    it('protocol-relative URLs reject with INVALID_URL', async () => {
      await expect(hurl.get('//evil.test/x')).rejects.toMatchObject({ type: 'INVALID_URL' })
    })

    it('is routed through error interceptors', async () => {
      let seen: string | undefined
      hurl.interceptors.error.use((e) => { seen = e.type; return e })
      await expect(hurl.get('//evil.test/x')).rejects.toBeInstanceOf(HurlError)
      expect(seen).toBe('INVALID_URL')
    })

    it('is not retried', async () => {
      await expect(hurl.get('//evil.test/x', { retry: { count: 3, delay: 1 } })).rejects.toMatchObject({ type: 'INVALID_URL', retries: 0 })
    })
  })
})
