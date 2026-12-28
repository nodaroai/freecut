import { create } from 'zustand'

/**
 * Phone layout: while on, a tap on a clip adds it to the selection or takes it
 * out, what Ctrl or Cmd does for a mouse. The clip bar turns it on and off.
 */
export const usePhoneMultiSelectStore = create<{
  active: boolean
  setActive: (active: boolean) => void
}>((set) => ({
  active: false,
  setActive: (active) => set({ active }),
}))
