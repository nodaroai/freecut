// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'

import { isFetchableMedia, takeMediaOrigins } from './media-origins'

// The module keeps the parent's list for the page's life: these run in order.
describe('the media origins a parent names', () => {
  it('leave the fetch rule alone until a parent names some', () => {
    expect(isFetchableMedia('https://anywhere.example/a.mp4')).toBe(true)
    expect(isFetchableMedia('http://anywhere.example/a.mp4')).toBe(false)
    expect(isFetchableMedia('data:video/mp4;base64,AAAA')).toBe(false)
    expect(isFetchableMedia('blob:https://anywhere.example/0')).toBe(false)
    expect(isFetchableMedia('not an address')).toBe(false)
  })

  it('hold every fetch to them once named, exactly, scheme, host and port', () => {
    takeMediaOrigins([
      'https://media.example',
      'https://cdn.example:8443/',
      'https://cdn.example/path',
      'http://plain.example',
      '*',
      7,
    ])
    expect(isFetchableMedia('https://media.example/a/b.mp4?x=1')).toBe(true)
    expect(isFetchableMedia('https://MEDIA.example/a.mp4')).toBe(true)
    expect(isFetchableMedia('https://cdn.example:8443/a.mp4')).toBe(true)
    expect(isFetchableMedia('https://cdn.example/a.mp4')).toBe(false)
    expect(isFetchableMedia('https://sub.media.example/a.mp4')).toBe(false)
    expect(isFetchableMedia('https://media.example.evil.example/a.mp4')).toBe(false)
    expect(isFetchableMedia('https://user@elsewhere.example/a.mp4')).toBe(false)
    expect(isFetchableMedia('http://plain.example/a.mp4')).toBe(false)
  })

  it('are replaced by the next list, and an empty list fetches nothing', () => {
    takeMediaOrigins(['https://other.example'])
    expect(isFetchableMedia('https://media.example/a.mp4')).toBe(false)
    expect(isFetchableMedia('https://other.example/a.mp4')).toBe(true)
    takeMediaOrigins([])
    expect(isFetchableMedia('https://other.example/a.mp4')).toBe(false)
  })
})

describe('the step that needs a list first', () => {
  it('fetches nothing without a list once it is on, and holds to a given list either way', async () => {
    // A fresh copy of the module: no parent has named a list yet.
    vi.resetModules()
    const { isFetchableMedia: fresh, takeMediaOrigins: take } = await import('./media-origins')
    expect(fresh('https://media.example/a.mp4', false)).toBe(true)
    expect(fresh('https://media.example/a.mp4', true)).toBe(false)
    take(['https://media.example'])
    expect(fresh('https://media.example/a.mp4', true)).toBe(true)
    expect(fresh('https://other.example/a.mp4', true)).toBe(false)
    expect(fresh('https://other.example/a.mp4', false)).toBe(false)
  })
})
