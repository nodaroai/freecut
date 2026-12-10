import { beforeEach, describe, expect, it } from 'vitest'
import {
  handleActivity,
  newLines,
  readActivityLines,
  useActivityLog,
  watchActivity,
} from './activity-log'
import { handlePresence } from '../../services/presence-message'
import { usePresenceStore } from '../../stores/presence-store'

const cursor = (id: string, note?: string) => ({ id, name: id.split('#')[0]!, color: '#f00', note })

// The log and the presence picture are page-wide: each test starts from a page
// that has heard nothing yet (a reload).
beforeEach(() => {
  useActivityLog.setState({ entries: [], fed: false })
  usePresenceStore.setState({ cursors: [], highlights: [], notesUnlogged: false })
})

/** A NODARO_PRESENCE message as the parent sends it, through the editor's own reader. */
const presence = (payload: Record<string, unknown>) =>
  handlePresence(new MessageEvent('message', { data: { type: 'NODARO_PRESENCE', payload } }))

/** A NODARO_ACTIVITY message as the parent sends it. */
const activity = (text: string) =>
  handleActivity(
    new MessageEvent('message', {
      data: {
        type: 'NODARO_ACTIVITY',
        payload: { lines: [{ agent: 'Inky', color: '#f5b942', text }] },
      },
    }),
    () => 5,
  )

const logged = () => useActivityLog.getState().entries.map((e) => e.text)
const pointer = (note: string) => ({ id: 'snip', name: 'Snip', color: '#ff4d9d', frame: 10, note })

describe('the agents activity log', () => {
  it('writes a line when an agent says something new, once', () => {
    const said = new Map([['echo', 'captions']])
    expect(newLines([cursor('echo', 'captions'), cursor('snip', 'cut a pause')], said)).toEqual([
      { agent: 'snip', name: 'snip', color: '#f00', text: 'cut a pause' },
    ])
  })

  it('treats a station character as its agent and skips silent cursors', () => {
    const said = new Map([['echo', 'waiting']])
    expect(newLines([cursor('echo#station', 'waiting'), cursor('pix')], said)).toEqual([])
  })

  it('keeps the log as presence changes', () => {
    useActivityLog.setState({ entries: [], fed: false })
    const stop = watchActivity(() => 1000)
    usePresenceStore.getState().setPresence([cursor('snip', 'cut a pause')], [])
    usePresenceStore.getState().setPresence([cursor('snip', 'cut a pause')], [])
    usePresenceStore.getState().setPresence([cursor('snip', 'tightened the start')], [])
    stop()
    expect(useActivityLog.getState().entries.map((e) => e.text)).toEqual([
      'cut a pause',
      'tightened the start',
    ])
  })
})

describe('lines the parent writes', () => {
  it('reads each line and refuses what is not one', () => {
    expect(
      readActivityLines({
        lines: [
          { agent: 'Echo', color: '#ff8fc0', text: 'Heard 71 words' },
          { agent: 'Bass', color: 'red; background:url(x)', text: 'Music under the voice' },
          { agent: '', color: '#fff', text: 'no one said this' },
          'not a line',
        ],
      }),
    ).toEqual([
      { agent: 'Echo', color: '#ff8fc0', text: 'Heard 71 words' },
      { agent: 'Bass', color: '#a3a3b8', text: 'Music under the voice' },
    ])
    expect(readActivityLines(null)).toEqual([])
  })

  it('takes over the log from the cursors once the parent writes it', () => {
    useActivityLog.setState({ entries: [], fed: false })
    const stop = watchActivity(() => 5)
    const lines = [{ agent: 'Inky', color: '#f5b942', text: 'Two titles' }]
    handleActivity(new MessageEvent('message', { data: { payload: { lines } } }), () => 5)
    usePresenceStore.getState().setPresence([cursor('snip', 'a note the parent also logged')], [])
    stop()
    expect(useActivityLog.getState().entries.map((e) => e.text)).toEqual(['Two titles'])
  })
})

describe('NODARO_PRESENCE notesUnlogged', () => {
  it('without it, a note is logged until the parent writes a line (as before)', () => {
    const stop = watchActivity(() => 1)
    presence({ cursors: [pointer('cut a pause')] })
    presence({ cursors: [pointer('tightened the start')] })
    activity('Two titles')
    presence({ cursors: [pointer('a note the parent also logged')] })
    stop()

    expect(logged()).toEqual(['cut a pause', 'tightened the start', 'Two titles'])
    expect(usePresenceStore.getState().notesUnlogged).toBe(false)
  })

  it('with true, no note is logged, even before any line, and it is still on the cursor', () => {
    const stop = watchActivity(() => 1)
    presence({ cursors: [pointer('looking at the intro')], notesUnlogged: true })
    stop()

    expect(logged()).toEqual([])
    expect(usePresenceStore.getState().cursors).toEqual([pointer('looking at the intro')])
  })

  it('holds for the rest of the page, for a later message without it too', () => {
    const stop = watchActivity(() => 1)
    presence({ cursors: [pointer('first')], notesUnlogged: true })
    presence({ cursors: [pointer('second')] })
    presence({ cursors: [pointer('third')], notesUnlogged: false })
    stop()

    expect(logged()).toEqual([])
    expect(usePresenceStore.getState().notesUnlogged).toBe(true)
  })

  it('holds across the log being watched again (the studio laid out again)', () => {
    const first = watchActivity(() => 1)
    presence({ cursors: [pointer('first')], notesUnlogged: true })
    first()
    const second = watchActivity(() => 2)
    presence({ cursors: [pointer('second')] })
    second()

    expect(logged()).toEqual([])
  })

  it('holds when it came before the log was watched', () => {
    presence({ cursors: [], notesUnlogged: true })
    const stop = watchActivity(() => 1)
    presence({ cursors: [pointer('looking at the intro')] })
    stop()

    expect(logged()).toEqual([])
  })

  it('still logs the lines the parent writes', () => {
    const stop = watchActivity(() => 1)
    presence({ cursors: [pointer('looking at the intro')], notesUnlogged: true })
    activity('Two titles')
    stop()

    expect(logged()).toEqual(['Two titles'])
  })

  it('is honoured only as the boolean true', () => {
    const stop = watchActivity(() => 1)
    presence({ cursors: [pointer('one')], notesUnlogged: 'true' })
    presence({ cursors: [pointer('two')], notesUnlogged: 1 })
    stop()

    expect(logged()).toEqual(['one', 'two'])
    expect(usePresenceStore.getState().notesUnlogged).toBe(false)
  })
})
