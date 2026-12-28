/**
 * Where the editor fetches a parent's media from. A parent names the exact
 * origins its deployment keeps media on with `mediaOrigins` on
 * NODARO_LOAD_VIDEO, the message every parent sends first; the latest list
 * holds, and the editor fetches a parent's media only from those origins.
 */
import { createLogger } from '@/shared/logging/logger'

const log = createLogger('embedded-media-origins')

/** The most origins a parent may name. */
const MAX_ORIGINS = 32

let allowed: ReadonlySet<string> | null = null

/** Whether an address is one the editor fetches at all: https, or plain http on this machine in a development build. */
function fetchableScheme(url: URL): boolean {
  if (url.protocol === 'https:') return true
  return (
    import.meta.env.DEV &&
    url.protocol === 'http:' &&
    ['localhost', '127.0.0.1'].includes(url.hostname)
  )
}

/** An origin as a parent names one, exactly: a fetchable scheme and host, nothing after it. */
function readOrigin(value: unknown): string | null {
  if (typeof value !== 'string') return null
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return null
  }
  const exact = value === url.origin || value === `${url.origin}/`
  return exact && fetchableScheme(url) ? url.origin : null
}

/**
 * Takes the origins a parent named in `mediaOrigins`, when it named any: a
 * list replaces the one before it, and an entry that is not an exact origin
 * is left out. A field that is not a list changes nothing.
 */
export function takeMediaOrigins(value: unknown): void {
  if (value === undefined) return
  if (!Array.isArray(value)) {
    log.warn('mediaOrigins is not a list of origins; the media origins stay as they were')
    return
  }
  const origins = value.slice(0, MAX_ORIGINS).map(readOrigin)
  const kept = origins.filter((origin): origin is string => origin !== null)
  if (kept.length < value.length) {
    log.warn('Some mediaOrigins are not exact https origins and were left out', {
      given: value.length,
      kept: kept.length,
    })
  }
  allowed = new Set(kept)
}

/**
 * Whether the editor needs a parent to have named its media origins before it
 * fetches any of the parent's media. The one switch for that step.
 */
const ORIGINS_REQUIRED = false

/** Whether the editor fetches this address for a parent's media. */
export function isFetchableMedia(address: string, originsRequired = ORIGINS_REQUIRED): boolean {
  let url: URL
  try {
    url = new URL(address)
  } catch {
    return false
  }
  if (!fetchableScheme(url)) return false
  if (allowed === null) return !originsRequired
  return allowed.has(url.origin)
}
