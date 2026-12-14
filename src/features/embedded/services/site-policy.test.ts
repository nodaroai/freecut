// @vitest-environment node

// What the editor's site tells a browser it may load from (the Caddyfile's
// two content security policies), and that the other headers stay as they are.
import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

const caddyfile = readFileSync('Caddyfile', 'utf8')

/** Every value of one header the Caddyfile sets. */
const headerValues = (name: string): string[] =>
  [...caddyfile.matchAll(new RegExp(`^\\s*${name}\\s+"([^"]*)"`, 'gm'))].map((m) => m[1] ?? '')

/** A policy as directive name → its sources. */
function directives(policy: string): Map<string, string[]> {
  const read = new Map<string, string[]>()
  for (const part of policy.split(';')) {
    const [name, ...sources] = part.trim().split(/\s+/)
    if (name) read.set(name, sources)
  }
  return read
}

const MEDIA_ORIGINS = '{$FREECUT_MEDIA_ORIGINS}'

const [enforcedPolicy = '', ...moreEnforced] = headerValues('Content-Security-Policy')
const [reportOnlyPolicy = '', ...moreReportOnly] = headerValues(
  'Content-Security-Policy-Report-Only',
)
const enforced = directives(enforcedPolicy)
const reportOnly = directives(reportOnlyPolicy)

/** A source that would admit any host: a bare scheme, a lone wildcard, or a wildcard host other than the animation library's. */
const isOpen = (source: string) =>
  /^(?:https?|wss?):$/.test(source) ||
  source === '*' ||
  (source.includes('*') &&
    source !== 'https://*.lottiefiles.com' &&
    source !== 'http://localhost:*' &&
    !/^https:\/\/\*\.(?:huggingface\.co|hf\.co)$/.test(source))

describe('the headers the site keeps', () => {
  it('keeps cross-origin isolation and the frame header exactly as they were', () => {
    expect(headerValues('Cross-Origin-Embedder-Policy')).toEqual(['credentialless'])
    expect(headerValues('Cross-Origin-Opener-Policy')).toEqual(['same-origin-allow-popups'])
    expect(headerValues('Cross-Origin-Resource-Policy')).toEqual(['cross-origin'])
    expect(headerValues('X-Frame-Options')).toEqual([''])
    expect(caddyfile).toContain(
      'header @assets Cache-Control "public, max-age=31536000, immutable"',
    )
    expect(caddyfile).toContain('header @revalidate Cache-Control "no-cache"')
  })

  it('sends one enforced policy and one report-only policy', () => {
    expect(enforcedPolicy).not.toBe('')
    expect(moreEnforced).toEqual([])
    expect(reportOnlyPolicy).not.toBe('')
    expect(moreReportOnly).toEqual([])
  })
})

describe('the enforced policy', () => {
  it('holds framing, plugins, <base>, pictures and media elements, and nothing else yet', () => {
    expect([...enforced.keys()]).toEqual([
      'frame-ancestors',
      'object-src',
      'base-uri',
      'img-src',
      'media-src',
    ])
    expect(enforced.get('object-src')).toEqual(["'none'"])
    expect(enforced.get('base-uri')).toEqual(["'self'"])
  })

  it('loads pictures and media only from the editor, data: and blob:, and the media origins it is given', () => {
    expect(enforced.get('img-src')).toEqual([
      "'self'",
      'data:',
      'blob:',
      'https://*.lottiefiles.com',
      MEDIA_ORIGINS,
    ])
    expect(enforced.get('media-src')).toEqual(["'self'", 'blob:', MEDIA_ORIGINS])
    for (const name of ['img-src', 'media-src']) {
      for (const source of enforced.get(name) ?? [])
        expect(isOpen(source), `${name} ${source}`).toBe(false)
    }
  })

  it('takes the media origins from configuration, and reads as a policy with or without them', () => {
    for (const origins of [
      '',
      'https://cdn.example',
      'https://cdn.example https://media.example',
    ]) {
      const policy = directives(enforcedPolicy.replaceAll(MEDIA_ORIGINS, origins))
      const expected = origins ? origins.split(' ') : []
      expect(policy.get('media-src')).toEqual(["'self'", 'blob:', ...expected])
    }
  })
})

describe('the report-only policy', () => {
  it('names every directive the editor is to be held to', () => {
    for (const name of [
      'default-src',
      'script-src',
      'style-src',
      'font-src',
      'img-src',
      'media-src',
      'connect-src',
      'worker-src',
      'frame-src',
      'object-src',
      'base-uri',
      'form-action',
      'manifest-src',
    ]) {
      expect(reportOnly.has(name), name).toBe(true)
    }
    // A browser ignores frame-ancestors in a report-only policy; the enforced one holds it.
    expect(reportOnly.has('frame-ancestors')).toBe(false)
  })

  it('reports what the enforced policy refuses, the same way', () => {
    for (const name of enforced.keys()) {
      if (name === 'frame-ancestors') continue
      expect(reportOnly.get(name), name).toEqual(enforced.get(name))
    }
  })

  it('never opens a directive to any host, never allows eval or inline scripts, and reaches the media origins', () => {
    for (const [name, sources] of reportOnly) {
      for (const source of sources) expect(isOpen(source), `${name} ${source}`).toBe(false)
    }
    expect(reportOnly.get('script-src')).not.toContain("'unsafe-eval'")
    expect(reportOnly.get('script-src')).not.toContain("'unsafe-inline'")
    expect(reportOnly.get('connect-src')).toContain(MEDIA_ORIGINS)
    expect(reportOnly.get('frame-src')).toEqual(["'none'"])
    expect(reportOnly.get('object-src')).toEqual(["'none'"])
  })
})
