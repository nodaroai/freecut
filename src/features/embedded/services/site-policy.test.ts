// @vitest-environment node

// What the editor's site tells a browser it may load from (the Caddyfile's
// content security policies), the settings it starts on, and that the other
// headers stay as they are.
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

const caddyfile = readFileSync('Caddyfile', 'utf8')
const dockerfile = readFileSync('Dockerfile', 'utf8')

/** Every value of one header the Caddyfile sets in its main header block. */
const headerValues = (name: string): string[] =>
  [...caddyfile.matchAll(new RegExp(`^\\s*\\+?${name}\\s+"([^"]*)"`, 'gm'))].map((m) => m[1] ?? '')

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
const framedLine = /^\s*header @framedEnforced \+Content-Security-Policy "([^"]*)"$/m.exec(
  caddyfile,
)
const framed = directives(framedLine?.[1] ?? '')
const framedMatcher = /^\s*@framedEnforced expression `([^`]*)`$/m.exec(caddyfile)?.[1] ?? ''

/** A source that would admit any host: a bare scheme, a lone wildcard, or a wildcard host other than the model hosts'. */
const isOpen = (source: string) =>
  /^(?:https?|wss?):$/.test(source) ||
  source === '*' ||
  (source.includes('*') &&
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

  it('sends one enforced policy and one report-only policy, and says a response varies by how it was loaded', () => {
    expect(enforcedPolicy).not.toBe('')
    expect(moreEnforced).toEqual([])
    expect(reportOnlyPolicy).not.toBe('')
    expect(moreReportOnly).toEqual([])
    expect(headerValues('Vary')).toEqual(['Sec-Fetch-Dest'])
  })
})

describe('the enforced policy', () => {
  it('holds framing, plugins, <base>, pictures and media elements', () => {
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

  it('loads pictures and media only from the editor, data: and blob:, and the animation library’s previews', () => {
    expect(enforced.get('img-src')).toEqual([
      "'self'",
      'data:',
      'blob:',
      'https://assets-v2.lottiefiles.com',
    ])
    expect(enforced.get('media-src')).toEqual(["'self'", 'blob:'])
    expect(enforcedPolicy).not.toContain(MEDIA_ORIGINS)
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

  it('never opens a directive to any host, never allows eval or inline scripts, and names the media origins only for connections', () => {
    for (const [name, sources] of reportOnly) {
      for (const source of sources) expect(isOpen(source), `${name} ${source}`).toBe(false)
      if (name !== 'connect-src') expect(sources, name).not.toContain(MEDIA_ORIGINS)
    }
    expect(reportOnly.get('script-src')).not.toContain("'unsafe-eval'")
    expect(reportOnly.get('script-src')).not.toContain("'unsafe-inline'")
    expect(reportOnly.get('connect-src')).toContain(MEDIA_ORIGINS)
    expect(reportOnly.get('frame-src')).toEqual(["'none'"])
  })
})

describe('connections of the editor loaded inside a frame, and of its workers', () => {
  it('are enforced only when the setting says so, for a load inside a frame or a worker', () => {
    expect(framedMatcher).toBe(
      '{http.request.header.Sec-Fetch-Dest} in ["iframe", "frame", "object", "embed", "worker", "sharedworker"] && {env.FREECUT_FRAMED_CONNECT} == "enforce"',
    )
  })

  it('are held to the same connections the report-only policy names, and nothing else', () => {
    expect([...framed.keys()]).toEqual(['connect-src'])
    expect(framed.get('connect-src')).toEqual(reportOnly.get('connect-src'))
  })
})

describe('the settings the server starts on', () => {
  const check = (env: Record<string, string>) =>
    spawnSync('sh', ['scripts/check-site-env.sh'], {
      env: { PATH: process.env.PATH ?? '', ...env },
    }).status

  it('reads as a policy with no media origins at all', () => {
    const policy = directives(reportOnlyPolicy.replaceAll(MEDIA_ORIGINS, ''))
    expect(policy.get('connect-src')?.at(-1)).toBe('https://api.github.com')
    expect(check({})).toBe(0)
  })

  it('starts on exact https origins, and refuses to start on anything else', () => {
    expect(check({ FREECUT_MEDIA_ORIGINS: 'https://cdn.example' })).toBe(0)
    expect(check({ FREECUT_MEDIA_ORIGINS: 'https://cdn.example https://media.example:8443' })).toBe(
      0,
    )
    for (const value of [
      'https://cdn.example/',
      'http://cdn.example',
      'https://*.example',
      'https://cdn.example"',
      "https://cdn.example'",
      'https://cdn.example;',
      'https://a.example\nhttps://b.example',
    ]) {
      expect(check({ FREECUT_MEDIA_ORIGINS: value }), value).toBe(1)
    }
  })

  it('starts only on a known choice for framed connections, and enforces them only with media origins', () => {
    for (const value of ['', 'report']) expect(check({ FREECUT_FRAMED_CONNECT: value })).toBe(0)
    expect(
      check({ FREECUT_FRAMED_CONNECT: 'enforce', FREECUT_MEDIA_ORIGINS: 'https://cdn.example' }),
    ).toBe(0)
    expect(check({ FREECUT_FRAMED_CONNECT: 'enforce' })).toBe(1)
    expect(check({ FREECUT_FRAMED_CONNECT: 'yes' })).toBe(1)
  })

  it('checks the settings before the server starts', () => {
    expect(dockerfile).toContain('COPY scripts/check-site-env.sh /usr/local/bin/check-site-env.sh')
    expect(dockerfile).toMatch(/CMD \[.*check-site-env\.sh && exec caddy run/)
  })
})
