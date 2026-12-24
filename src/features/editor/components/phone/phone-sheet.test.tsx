import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vite-plus/test'
import '@/i18n'
import { PhoneSheet } from './phone-sheet'

function renderSheet(open: boolean, onClose = vi.fn()) {
  const view = render(
    <PhoneSheet open={open} title="Text" onClose={onClose}>
      <input aria-label="field" />
    </PhoneSheet>,
  )
  const sheet = view.container.querySelector<HTMLElement>('[data-phone-sheet]')!
  return { onClose, sheet, bar: sheet.querySelector('.phone-sheet-bar')! }
}

describe('PhoneSheet', () => {
  it('keeps its content but hides it while closed', () => {
    const { sheet } = renderSheet(false)
    expect(sheet.hidden).toBe(true)
    expect(sheet.querySelector('input')).not.toBeNull()
  })

  it('grows on a drag up, shrinks on a drag down, then closes', () => {
    const { sheet, bar, onClose } = renderSheet(true)
    const drag = (from: number, to: number) => {
      fireEvent.pointerDown(bar, { clientY: from })
      fireEvent.pointerUp(bar, { clientY: to })
    }
    drag(300, 200)
    expect(sheet.dataset.expanded).toBe('true')
    drag(100, 200)
    expect(sheet.dataset.expanded).toBeUndefined()
    expect(onClose).not.toHaveBeenCalled()
    drag(300, 400)
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('takes the whole work area while a field in it has the keyboard', () => {
    const { sheet } = renderSheet(true)
    fireEvent.focus(screen.getByLabelText('field'))
    expect(sheet.dataset.expanded).toBe('true')
    fireEvent.blur(screen.getByLabelText('field'))
    expect(sheet.dataset.expanded).toBeUndefined()
  })

  it('closes on Escape', () => {
    const { onClose } = renderSheet(true)
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledOnce()
  })
})
