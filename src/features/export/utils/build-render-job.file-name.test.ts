// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'

vi.mock('../deps/renderer', () => ({
  mapRequestedClientSettings: vi.fn(() => ({
    clientSettings: { container: 'mp4' },
    exportMode: 'video',
  })),
  resolveClientSettings: vi.fn(async () => ({
    clientSettings: { container: 'mp4' },
    exportMode: 'video',
  })),
}))
vi.mock('./smart-copy', () => ({ assessSmartCopyEligibility: vi.fn(() => ({ eligible: false })) }))

import { buildRenderJob } from './build-render-job'

describe('an export file’s name', () => {
  it('is a file name, whatever the project or sequence is called', async () => {
    const job = await buildRenderJob({
      settings: {} as never,
      capture: {
        snapshot: {
          tracks: [],
          items: [],
          transitions: [],
          keyframes: [],
          fps: 30,
          width: 1920,
          height: 1080,
        },
        fps: 30,
        projectId: 'p1',
        projectName: 'Cut - Intro:Setup//Live\\Take',
        durationFrames: 30,
        storeInPoint: null,
        storeOutPoint: null,
        markers: [],
      } as never,
    })
    expect(job.fileName).toBe('Cut - Intro_Setup__Live_Take.mp4')
    // The name shown in the queue stays as the person wrote it.
    expect(job.name).toContain('Intro:Setup//Live')
  })
})
