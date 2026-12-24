import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { usePhoneBack } from './phone-back'

const wait = (ms: number) => act(() => new Promise((resolve) => setTimeout(resolve, ms)))
const hasEntry = () => 'phoneLayer' in ((window.history.state ?? {}) as object)

describe('usePhoneBack', () => {
  const closeSheet = vi.fn()
  const setup = (open: boolean) =>
    renderHook(({ sheetOpen }) => usePhoneBack(sheetOpen, closeSheet), {
      initialProps: { sheetOpen: open },
    })

  beforeEach(() => {
    closeSheet.mockClear()
    window.history.replaceState(null, '')
  })
  afterEach(() => vi.restoreAllMocks())

  it('closes the open sheet on Back, at the same address', async () => {
    const address = window.location.href
    const view = setup(true)
    await wait(20)
    expect(hasEntry()).toBe(true)
    window.history.back()
    await wait(50)
    expect(closeSheet).toHaveBeenCalledOnce()
    view.rerender({ sheetOpen: false })
    await wait(350)
    expect(hasEntry()).toBe(false)
    expect(window.location.href).toBe(address)
    view.unmount()
  })

  it('takes its entry away when the sheet is closed by hand', async () => {
    const view = setup(true)
    await wait(20)
    view.rerender({ sheetOpen: false })
    await wait(80)
    expect(hasEntry()).toBe(false)
    expect(closeSheet).not.toHaveBeenCalled()
    view.unmount()
  })

  it('adds nothing to the history of a page that frames the editor', async () => {
    vi.spyOn(window, 'parent', 'get').mockReturnValue({} as Window)
    const length = window.history.length
    const view = setup(true)
    await wait(20)
    expect(hasEntry()).toBe(false)
    expect(window.history.length).toBe(length)
    view.unmount()
  })
})
