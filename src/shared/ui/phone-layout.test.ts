import { renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { usePhoneLayout, usePhoneLayoutPage } from './phone-layout'

afterEach(() => {
  vi.unstubAllGlobals()
  document.head.innerHTML = ''
})

describe('usePhoneLayout', () => {
  it('asks for a narrow window or a touch screen with a short side', () => {
    const queries: string[] = []
    vi.stubGlobal('matchMedia', (query: string) => {
      queries.push(query)
      return { matches: true, addEventListener: () => {}, removeEventListener: () => {} }
    })
    expect(renderHook(() => usePhoneLayout()).result.current).toBe(true)
    expect(queries[0]).toContain('(max-width: 767.98px)')
    expect(queries[0]).toContain('(pointer: coarse)')
  })
})

describe('usePhoneLayoutPage', () => {
  it('marks the page and its viewport only while it is on', () => {
    document.head.innerHTML = '<meta name="viewport" content="width=device-width">'
    const meta = document.querySelector('meta')!
    const { unmount } = renderHook(() => usePhoneLayoutPage(true))
    expect(document.documentElement.hasAttribute('data-phone-layout')).toBe(true)
    expect(meta.content).toContain('viewport-fit=cover')
    unmount()
    expect(document.documentElement.hasAttribute('data-phone-layout')).toBe(false)
    expect(meta.content).toBe('width=device-width')
  })
})
