/** Resolves localhost URLs to IPv4 127.0.0.1 when reachable to avoid Windows IPv6 connect stalls. */
import { createConnection } from 'node:net'

const PROBE_TIMEOUT_MS = 500

function defaultPort(protocol: string): number {
  return protocol === 'https:' ? 443 : 80
}

function normalizedOriginKey(raw: string): string {
  try {
    const parsed = new URL(raw)
    const host = parsed.hostname.toLowerCase() === 'localhost' ? '127.0.0.1' : parsed.hostname.toLowerCase()
    const port = parsed.port === '' ? String(defaultPort(parsed.protocol)) : parsed.port
    return parsed.protocol + '//' + host + ':' + port + parsed.pathname.replace(/\/+$/, '')
  } catch {
    return raw.replace(/\/+$/, '')
  }
}

/**
 * Compares two GraphDB base URLs while treating localhost and 127.0.0.1 on the same port as identical.
 * @param left - first configured or recorded GraphDB base URL.
 * @param right - second configured or recorded GraphDB base URL.
 * @returns true when both URLs target the same GraphDB service origin and base path.
 */
export function sameGraphdbRepoUrl(left: string, right: string): boolean {
  return normalizedOriginKey(left) === normalizedOriginKey(right)
}

/**
 * Returns an IPv4 loopback clone when a localhost URL accepts TCP on 127.0.0.1.
 * @param url - validated target URL.
 * @param signal - optional caller cancellation signal.
 * @returns a 127.0.0.1 URL if IPv4 loopback answers within the probe window, otherwise the original URL.
 */
export async function resolveReachableLoopbackUrl(url: URL, signal?: AbortSignal): Promise<URL> {
  if (url.hostname.toLowerCase() !== 'localhost') return url
  signal?.throwIfAborted()
  const port = url.port === '' ? defaultPort(url.protocol) : Number(url.port)
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return url

  const reachable = await new Promise<boolean>((resolve, reject) => {
    let settled = false
    const socket = createConnection({ host: '127.0.0.1', port })
    const finish = (ok: boolean, aborted = false) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      socket.removeAllListeners()
      socket.destroy()
      if (aborted) reject(signal?.reason instanceof Error ? signal.reason : new Error('Aborted'))
      else resolve(ok)
    }
    const onAbort = () => { finish(false, true) }
    const timer = setTimeout(() => { finish(false) }, PROBE_TIMEOUT_MS)
    signal?.addEventListener('abort', onAbort, { once: true })
    socket.once('connect', () => { finish(true) })
    socket.once('error', () => { finish(false) })
  })

  if (!reachable) return url
  const resolved = new URL(url.href)
  resolved.hostname = '127.0.0.1'
  return resolved
}
