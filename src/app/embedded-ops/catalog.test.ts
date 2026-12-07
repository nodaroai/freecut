// @vitest-environment node

import { beforeEach, describe, expect, it } from 'vite-plus/test'

import { useProjectStore } from '@/features/projects/stores/project-store'
import { embeddedEditOpEngine } from '../embedded-edit-ops'
import { OPERATION_CATALOG } from './catalog'

// An open project, so an operation gets as far as reading its own fields.
beforeEach(() => {
  useProjectStore.setState({
    currentProject: {
      id: 'p1',
      name: 'Cut',
      metadata: { width: 1920, height: 1080, fps: 30 },
    } as never,
  })
})

describe('the operation catalogue', () => {
  // The catalogue is keyed by the exact union of the names the engine
  // dispatches (the headless handlers and the fork's own), so a missing or an
  // extra entry fails the type check; this holds the runtime side.
  it('the catalogue lists every operation the editor runs and nothing else', () => {
    const listed = OPERATION_CATALOG.map((entry) => entry.op)
    expect(new Set(listed).size).toBe(listed.length)

    for (const op of listed) {
      let error: unknown = null
      try {
        embeddedEditOpEngine.apply({ op })
      } catch (thrown) {
        error = thrown
      }
      // Each one is run: at most refused for its missing fields, never unknown.
      expect(String(error), op).not.toMatch(/Unknown edit op/)
    }
    expect(() => embeddedEditOpEngine.apply({ op: 'teleport' })).toThrow(/Unknown edit op/)
  })

  it('says for each operation its fields and what it does, in one line each', () => {
    for (const entry of OPERATION_CATALOG) {
      expect(entry.fields, entry.op).toMatch(/\S/)
      expect(entry.does, entry.op).toMatch(/\S/)
      expect(`${entry.fields}${entry.does}`, entry.op).not.toMatch(/\n/)
    }
  })

  it('reaches the bridge with the engine', () => {
    expect(embeddedEditOpEngine.catalog).toBe(OPERATION_CATALOG)
  })
})
