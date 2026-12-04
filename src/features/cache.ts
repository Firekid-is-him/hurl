import { HurlResponse, CacheConfig } from '../types/index.js'

type CacheEntry = {
  response: HurlResponse
  expiresAt: number
}

const store = new Map<string, CacheEntry>()
// Maximum cache size to prevent unbounded memory growth (OOM)
const MAX_CACHE_SIZE = 1000
const SEP = '\u0000'

// Request headers that carry the caller's identity. Responses to the same URL can differ
// per identity, so they are part of the cache / dedupe key.
const IDENTITY_HEADERS = ['authorization', 'cookie', 'proxy-authorization']

/**
 * Builds the part of the cache/dedupe key that depends on who is asking:
 * identity headers (incl. an API-key header, if used) and the credentials mode.
 * Per-request headers such as trace IDs are deliberately excluded so they don't defeat caching.
 */
export function buildVaryKey(
  headers: Record<string, string>,
  auth?: { type: string; key?: string; in?: string },
  credentials?: string
): string {
  const names = new Set(IDENTITY_HEADERS)
  if (auth?.type === 'apikey' && auth.in !== 'query' && auth.key) names.add(auth.key.toLowerCase())

  const parts: string[] = []
  for (const [name, value] of Object.entries(headers)) {
    const lower = name.toLowerCase()
    if (names.has(lower)) parts.push(`${lower}:${value}`)
  }
  parts.sort()
  parts.push(`credentials:${credentials ?? ''}`)
  return parts.join('\n')
}

export function getCacheKey(url: string, config?: CacheConfig, vary = '') {
  return `${config?.key ?? url}${SEP}${vary}`
}

// Cached data must not be shared by reference with callers, or a caller mutating
// `res.data` would corrupt later cache hits. Returns undefined if the value can't be cloned.
function cloneData(data: unknown): { value: unknown } | undefined {
  if (data instanceof ArrayBuffer) return { value: data.slice(0) }
  if (typeof structuredClone !== 'function') return { value: data }
  try {
    return { value: structuredClone(data) }
  } catch {
    return undefined
  }
}

export function getFromCache(key: string): HurlResponse | null {
  const entry = store.get(key)
  if (!entry) return null
  if (Date.now() > entry.expiresAt) {
    store.delete(key)
    return null
  }

  const cloned = cloneData(entry.response.data)
  if (!cloned) return null

  return { ...entry.response, data: cloned.value, fromCache: true }
}

export function setInCache(key: string, response: HurlResponse, config: CacheConfig) {
  const cloned = cloneData(response.data)
  if (!cloned) return

  // Evict oldest entry (first key in Map) if we exceed MAX_CACHE_SIZE to prevent memory leaks
  if (store.size >= MAX_CACHE_SIZE && !store.has(key)) {
    const oldestKey = store.keys().next().value
    if (oldestKey !== undefined) {
      store.delete(oldestKey)
    }
  }

  store.set(key, {
    response: { ...response, data: cloned.value },
    expiresAt: Date.now() + config.ttl,
  })
}

/** Invalidates every cached variant (per identity) of a URL or custom cache key. */
export function invalidateCache(key: string) {
  const prefix = key + SEP
  for (const k of store.keys()) {
    if (k.startsWith(prefix)) store.delete(k)
  }
}

export function clearCache() {
  store.clear()
}
