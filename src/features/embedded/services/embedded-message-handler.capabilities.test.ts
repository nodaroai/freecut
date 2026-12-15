import { afterEach, describe, expect, it, vi } from 'vitest'

// Starting the handler mounts storage, which the test environment does not have.
vi.mock('./embedded-workspace', () => ({
  ensureEmbeddedWorkspaceMounted: vi.fn(async () => {}),
}))

import { initEmbeddedMessageHandler } from './embedded-message-handler'
import type { EditOpEngine } from './edit-ops-bridge'

/** The capabilities FREECUT_READY announced on the last start. */
function announced(post: { mock: { calls: unknown[][] } }): string[] {
  const ready = post.mock.calls
    .map((call) => call[0] as { type?: string; capabilities?: string[] })
    .filter((message) => message.type === 'FREECUT_READY')
    .at(-1)
  return ready?.capabilities ?? []
}

let post: { mock: { calls: unknown[][] }; mockRestore: () => void }
afterEach(() => post.mockRestore())

describe('FREECUT_READY capabilities', () => {
  it('announces the edit operations and caption highlighting with an operations engine', () => {
    post = vi.spyOn(window.parent, 'postMessage').mockImplementation(() => {})
    const engine: EditOpEngine = { prepare: async (op) => op, apply: () => null }
    initEmbeddedMessageHandler({
      openEditor: vi.fn(),
      saveLocation: () => () => {},
      loadEditOps: async () => engine,
    })

    expect(announced(post)).toEqual(
      expect.arrayContaining(['edit-ops', 'edit-ops-2', 'captions-word-highlight']),
    )
  })

  it('announces none of them without one', () => {
    post = vi.spyOn(window.parent, 'postMessage').mockImplementation(() => {})
    initEmbeddedMessageHandler({ openEditor: vi.fn(), saveLocation: () => () => {} })

    const capabilities = announced(post)
    expect(capabilities).toContain('timeline-read')
    expect(capabilities).toContain('presence-targets')
    expect(capabilities).toContain('compare')
    expect(capabilities).toContain('studio-host-buttons')
    expect(capabilities).toContain('media-origins')
    expect(capabilities).not.toContain('edit-ops')
    expect(capabilities).not.toContain('edit-ops-2')
    expect(capabilities).not.toContain('captions-word-highlight')
    expect(capabilities).not.toContain('agent-session')
  })

  it('FREECUT_READY lists agent-session with an operations engine', () => {
    post = vi.spyOn(window.parent, 'postMessage').mockImplementation(() => {})
    const engine: EditOpEngine = { prepare: async (op) => op, apply: () => null }
    initEmbeddedMessageHandler({
      openEditor: vi.fn(),
      saveLocation: () => () => {},
      loadEditOps: async () => engine,
    })

    expect(announced(post)).toContain('agent-session')
  })

  it('FREECUT_READY lists agent-deadline beside agent-session, and neither without an engine', () => {
    post = vi.spyOn(window.parent, 'postMessage').mockImplementation(() => {})
    const engine: EditOpEngine = { prepare: async (op) => op, apply: () => null }
    initEmbeddedMessageHandler({
      openEditor: vi.fn(),
      saveLocation: () => () => {},
      loadEditOps: async () => engine,
    })
    const withEngine = announced(post)
    expect(withEngine).toContain('agent-deadline')
    expect(withEngine.indexOf('agent-deadline')).toBe(withEngine.indexOf('agent-session') + 1)

    post.mockRestore()
    post = vi.spyOn(window.parent, 'postMessage').mockImplementation(() => {})
    initEmbeddedMessageHandler({ openEditor: vi.fn(), saveLocation: () => () => {} })
    expect(announced(post)).not.toContain('agent-deadline')
  })

  it('FREECUT_READY lists presence-notes-unlogged right after presence-targets, with or without an engine', () => {
    post = vi.spyOn(window.parent, 'postMessage').mockImplementation(() => {})
    initEmbeddedMessageHandler({ openEditor: vi.fn(), saveLocation: () => () => {} })
    const withoutEngine = announced(post)
    expect(withoutEngine).toContain('presence-notes-unlogged')
    expect(withoutEngine.indexOf('presence-notes-unlogged')).toBe(
      withoutEngine.indexOf('presence-targets') + 1,
    )

    post.mockRestore()
    post = vi.spyOn(window.parent, 'postMessage').mockImplementation(() => {})
    const engine: EditOpEngine = { prepare: async (op) => op, apply: () => null }
    initEmbeddedMessageHandler({
      openEditor: vi.fn(),
      saveLocation: () => () => {},
      loadEditOps: async () => engine,
    })
    expect(announced(post)).toContain('presence-notes-unlogged')
  })
})
