/**
 * Where the editor fetches a parent's media from. A parent names its media by
 * address in two places: NODARO_LOAD_VIDEO's `videoUrl` (when it sends no
 * buffer) and NODARO_OPEN_PROJECT's `media[].url`. The editor fetches an
 * address only over https (or, in a development build, plain http on this
 * machine), and, once the parent has said which origins its deployment keeps
 * media on, only from those.
 *
 * The parent says so with `mediaOrigins` on NODARO_LOAD_VIDEO, the message
 * every parent sends first: a list of exact origins (`https://media.example`,
 * no path and no wildcard). The latest list a parent sent holds; an empty list
 * lets the editor fetch nothing. A parent that never sends one keeps the
 * https rule alone, as before the list existed, so a parent can start sending
 * it without the two having to change together.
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

/** Whether the editor fetches this address for a parent's media. */
export function isFetchableMedia(address: string): boolean {
  let url: URL
  try {
    url = new URL(address)
  } catch {
    return false
  }
  if (!fetchableScheme(url)) return false
  return allowed === null || allowed.has(url.origin)
}
