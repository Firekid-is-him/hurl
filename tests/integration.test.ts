// Integration tests: real local HTTP server + the real global fetch (no mocking).
// These cover behaviour a mocked fetch cannot enforce, e.g. Node requires `duplex: 'half'`
// for stream request bodies, so removing that from src/core/request.ts fails these tests.

import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import hurl, { createInstance, clearCache, invalidateCache } from '../src/index'

let server: http.Server
let base = ''
const hits: Record<string, number> = {}

beforeAll(async () => {
  server = http.createServer(async (req, res) => {
    const p = new URL(req.url ?? '/', 'http://local').pathname
    hits[p] = (hits[p] ?? 0) + 1

    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    const body = Buffer.concat(chunks).toString()

    const json = (code: number, obj: unknown) => {
      res.writeHead(code, { 'content-type': 'application/json' })
      res.end(JSON.stringify(obj))
    }

    if (p === '/echo') return json(200, { method: req.method, headers: req.headers, body })
    if (p === '/flaky-echo') {
      // fails the first request, then echoes
      if ((hits[p] ?? 0) <= 1) return json(503, { attempt: hits[p] })
      return json(200, { attempt: hits[p], headers: req.headers, body })
    }
    if (p === '/big') {
      const buf = Buffer.alloc(100000, 97)
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': buf.length })
      return res.end(buf)
    }
    json(404, { error: 'not found' })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(async () => {
  ;(server as any).closeAllConnections?.()
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

beforeEach(() => {
  clearCache()
  hurl.defaults.reset()
  for (const k of Object.keys(hits)) delete hits[k]
})

type Progress = { loaded: number; total: number; percent: number }

describe('upload progress (real fetch)', () => {
  it('string body is delivered intact and progress ends at 100%', async () => {
    const events: Progress[] = []
    const r = await hurl.post<any>(`${base}/echo`, 'x'.repeat(50000), { onUploadProgress: (e) => events.push(e) })
    expect(r.data.body.length).toBe(50000)
    expect(events.at(-1)).toEqual({ loaded: 50000, total: 50000, percent: 100 })
  })

  it('Blob body', async () => {
    const events: Progress[] = []
    const r = await hurl.post<any>(`${base}/echo`, new Blob([Buffer.alloc(100000, 97)]), { onUploadProgress: (e) => events.push(e) })
    expect(r.data.body.length).toBe(100000)
    expect(events.at(-1)?.percent).toBe(100)
  })

  it('ArrayBuffer body', async () => {
    const events: Progress[] = []
    const buf = new Uint8Array(30000).fill(98).buffer
    const r = await hurl.post<any>(`${base}/echo`, buf, { onUploadProgress: (e) => events.push(e) })
    expect(r.data.body.length).toBe(30000)
    expect(events.at(-1)?.loaded).toBe(30000)
  })

  it('user-supplied ReadableStream body works', async () => {
    const stream = new Response('stream-body-123').body
    const r = await hurl.post<any>(`${base}/echo`, stream, { headers: { 'content-type': 'text/plain' } })
    expect(r.data.body).toBe('stream-body-123')
  })

  it('FormData: multipart boundary matches the body, file delivered, progress ends at 100%', async () => {
    const form = new FormData()
    form.append('field', 'value')
    form.append('file', new Blob([Buffer.alloc(9000, 97)]), 'a.bin')
    const events: Progress[] = []
    const r = await hurl.post<any>(`${base}/echo`, form, { onUploadProgress: (e) => events.push(e) })

    const boundary = /boundary=(.+)$/.exec(r.data.headers['content-type'])?.[1]
    expect(boundary).toBeTruthy()
    expect(r.data.body).toContain(`--${boundary}`)
    expect(r.data.body).toContain('name="field"')
    expect(r.data.body).toContain('a'.repeat(9000))
    expect(events.at(-1)?.loaded).toBe(events.at(-1)?.total)
    expect(events.at(-1)?.percent).toBe(100)
  })

  it('FormData without onUploadProgress still works', async () => {
    const form = new FormData()
    form.append('k', 'v')
    const r = await hurl.post<any>(`${base}/echo`, form)
    expect(r.data.headers['content-type']).toMatch(/multipart\/form-data; boundary=/)
    expect(r.data.body).toContain('name="k"')
  })
})

describe('retry re-sends upload bodies (real fetch)', () => {
  it('string body with progress is complete on the retried attempt', async () => {
    const r = await hurl.post<any>(`${base}/flaky-echo`, 'z'.repeat(20000), {
      retry: { count: 2, delay: 5 },
      onUploadProgress: () => {},
    })
    expect(hits['/flaky-echo']).toBe(2)
    expect(r.data.body.length).toBe(20000)
  })

  it('FormData gets a consistent boundary on the retried attempt', async () => {
    const form = new FormData()
    form.append('k', 'retry-me')
    const r = await hurl.post<any>(`${base}/flaky-echo`, form, {
      retry: { count: 2, delay: 5 },
      onUploadProgress: () => {},
    })
    const boundary = /boundary=(.+)$/.exec(r.data.headers['content-type'])?.[1]
    expect(hits['/flaky-echo']).toBe(2)
    expect(r.data.body).toContain(`--${boundary}`)
    expect(r.data.body).toContain('retry-me')
  })
})

describe('cache (real fetch)', () => {
  it('different bearer tokens on separate instances never share a cached response', async () => {
    const alice = createInstance({ baseUrl: base, auth: { type: 'bearer', token: 'ALICE' } })
    const bob = createInstance({ baseUrl: base, auth: { type: 'bearer', token: 'BOB' } })

    const a = await alice.get<any>('/echo', { cache: { ttl: 5000 } })
    const b = await bob.get<any>('/echo', { cache: { ttl: 5000 } })
    expect(b.fromCache).toBe(false)
    expect(a.data.headers.authorization).toBe('Bearer ALICE')
    expect(b.data.headers.authorization).toBe('Bearer BOB')
    expect(hits['/echo']).toBe(2)

    const a2 = await alice.get<any>('/echo', { cache: { ttl: 5000 } })
    expect(a2.fromCache).toBe(true)
    expect(a2.data.headers.authorization).toBe('Bearer ALICE')
    expect(hits['/echo']).toBe(2)
  })

  it('invalidateCache(url) clears every identity variant', async () => {
    const url = `${base}/echo`
    await hurl.get(url, { auth: { type: 'bearer', token: 'A' }, cache: { ttl: 5000 } })
    await hurl.get(url, { auth: { type: 'bearer', token: 'B' }, cache: { ttl: 5000 } })
    invalidateCache(url)
    const a = await hurl.get(url, { auth: { type: 'bearer', token: 'A' }, cache: { ttl: 5000 } })
    const b = await hurl.get(url, { auth: { type: 'bearer', token: 'B' }, cache: { ttl: 5000 } })
    expect(a.fromCache).toBe(false)
    expect(b.fromCache).toBe(false)
  })

  it('a cached ArrayBuffer is an independent copy', async () => {
    const a = await hurl.get<ArrayBuffer>(`${base}/big`, { cache: { ttl: 5000 } })
    new Uint8Array(a.data)[0] = 0
    const b = await hurl.get<ArrayBuffer>(`${base}/big`, { cache: { ttl: 5000 } })
    expect(b.fromCache).toBe(true)
    expect(new Uint8Array(b.data)[0]).toBe(97)
  })

  it('mutating res.data does not corrupt the cache', async () => {
    const a = await hurl.get<any>(`${base}/echo`, { cache: { ttl: 5000 } })
    a.data.method = 'MUTATED'
    const b = await hurl.get<any>(`${base}/echo`, { cache: { ttl: 5000 } })
    expect(b.fromCache).toBe(true)
    expect(b.data.method).toBe('GET')
  })
})
