import { createLogger } from '@/shared/logging/logger'
import { migrateProject } from '@/shared/projects/migrations'
import { useEmbeddedStore, type SaveExitMode } from '../stores/embedded-store'
import { roundToNearestAllowedFps } from '../utils/codec-mapping'
import { useProjectStore } from '../deps/projects-contract'
import { mediaLibraryService, mediaProcessorService } from '../deps/media-library-contract'
import { ensureEmbeddedWorkspaceMounted } from './embedded-workspace'
import { openOnEditWorkspace } from './embedded-start-workspace'
import { addMediaToTimelineAtPlayhead } from './timeline-add'
import {
  editOpsAvailable,
  handleApplyOps,
  handleGetTimeline,
  handleUndoEdit,
  setEditOpsLoader,
  type LoadEditOps,
} from './edit-ops-bridge'
import {
  claimImportedRef,
  clearImportedRefs,
  mediaIdForRef,
  type SettleImportedRef,
} from './imported-refs'
import { isFetchableMedia, takeMediaOrigins } from './media-origins'
import { withoutSavedSources } from './saved-sources'
import {
  handleGetProject,
  startProjectChangeAnnouncements,
  withoutProjectSwitch,
} from './cloud-project'
import {
  handleCancelOpen,
  handleOpenProject,
  openInProgress,
  setOpenProjectEditor,
  type SaveLocation,
} from './cloud-project-open'
import { projectLoadInProgress, trackProjectLoad } from './project-load'
import { handlePlayback } from './playback-control'
import { handlePresence } from './presence-message'
import { handleStudio } from './studio-message'
import { handleActivity } from '../components/studio/activity-log'
import { handleRenderFrames } from './frame-render-bridge'
import {
  filesOf,
  importAnswerFor,
  importFile,
  mediaIdOf,
  type ImportAnswer,
  type ImportFile,
} from './import-answer'
import {
  updateProject as updateProjectDB,
  getProject as getProjectDB,
} from '@/infrastructure/storage'

const log = createLogger('embedded-message-handler')

/**
 * What the handler needs from the app shell. A feature never imports the app
 * (`check:layer-boundaries`), so `src/app.tsx`, which owns the router, passes in
 * how to open a project in the editor when it starts the handler.
 */
export interface EmbeddedMessageHandlerDeps {
  readonly openEditor: (projectId: string) => void
  /**
   * Loads the operations engine for NODARO_APPLY_OPS on first use (it is kept
   * out of the first paint). Without it the editor does not offer `edit-ops`.
   */
  readonly loadEditOps?: LoadEditOps
  /**
   * Remembers where the app is and answers how to go back there: a failed
   * NODARO_OPEN_PROJECT goes back, so the editor never stays on a project it removed.
   * Required: without it a failed open can leave the editor on the removed project.
   */
  readonly saveLocation: SaveLocation
}

let openEditor: EmbeddedMessageHandlerDeps['openEditor'] = (projectId) => {
  log.error('Cannot open the editor: initEmbeddedMessageHandler was not called', { projectId })
}

/**
 * The parents that may frame this editor and send it commands, as CSP sources.
 * One list serves both checks: the Caddyfile sends it as `frame-ancestors` (a
 * test holds the two equal), and `isAllowedOrigin` accepts exactly the origins
 * it names.
 * - The nodaro.ai app hosts that embed the editor, each named exactly, https on
 *   the default port. Never a `*.nodaro.ai` wildcard: it would also admit
 *   cdn.nodaro.ai, the host that serves user uploads, and CSP cannot leave one
 *   host out of a wildcard.
 * - `http://localhost:<port>`, for local development and self-hosted installs.
 */
export const EMBED_PARENT_SOURCES = [
  "'self'",
  'https://nodaro.ai',
  'https://app.nodaro.ai',
  'https://next.nodaro.ai',
  'https://studio.nodaro.ai',
  'https://next.studio.nodaro.ai',
  'https://tools.nodaro.ai',
  'https://next.tools.nodaro.ai',
  'https://flow.nodaro.ai',
  'https://next.flow.nodaro.ai',
  'https://next.app.nodaro.ai',
  'https://launch-staging.nodaro.ai',
  'http://localhost:*',
] as const

// The source form read here: `scheme://host`, optionally followed by `:*` (any
// explicit port); without `:*` only the scheme's default port matches. Hosts
// are exact. Anything else admits nothing: a keyword such as 'self' (the editor
// itself, which sends no commands) or a wildcard host.
const SOURCE_FORM = /^(https?):\/\/([a-z0-9.-]+)(:\*)?$/

function sourceAdmits(source: string, url: URL): boolean {
  const form = SOURCE_FORM.exec(source)
  if (!form) return false
  const [, scheme, host, anyPort] = form
  if (url.protocol !== `${scheme}:`) return false
  const hasPort = url.port !== ''
  if (anyPort ? !hasPort : hasPort) return false
  return url.hostname === host
}

export function isAllowedOrigin(origin: string): boolean {
  let url: URL
  try {
    url = new URL(origin)
  } catch {
    return false // "null", "" and anything else that is not an origin
  }
  // Only an exact origin, as MessageEvent.origin serializes one: no path,
  // credentials, upper case or explicit default port.
  if (url.origin !== origin) return false
  return EMBED_PARENT_SOURCES.some((source) => sourceAdmits(source, url))
}

function postToParent(message: unknown) {
  const { parentOrigin } = useEmbeddedStore.getState()
  if (parentOrigin) {
    window.parent.postMessage(message, parentOrigin)
  }
}

// Primary clip's file/display name in the media bin — parents that name their
// clips (e.g. Studio's "Shot 1.mp4") pass payload.videoName; absent keeps the legacy name.
export function resolvePrimaryVideoName(videoName: unknown): string {
  return typeof videoName === 'string' && videoName.trim() ? videoName.trim() : 'nodaro-edit.mp4'
}

// A NODARO_LOAD_VIDEO with no primary video is the EMPTY-BOOT request
// (standalone hosts like Studio's /editor): open a fresh empty project and let
// the parent-bridged Import fill the media bin. Kept as a pure predicate so the
// contract is pinned by a test.
export function isEmptyBootPayload(payload: {
  videoUrl?: unknown
  videoBuffer?: unknown
}): boolean {
  return !payload.videoUrl && !payload.videoBuffer
}

// What Save & Exit hands the parent, from NODARO_LOAD_VIDEO's payload.saveExit:
// "video" asks for the timeline rendered (FREECUT_EXPORT_COMPLETE); absent or
// anything else keeps the project JSON alone (FREECUT_SAVE_EXIT), so parents
// that never send the field are unchanged.
export function resolveSaveExitMode(saveExit: unknown): SaveExitMode {
  return saveExit === 'video' ? 'video' : 'project'
}

// Use pre-fetched buffer if provided (avoids CORS), otherwise fetch URL
async function fetchPrimaryBlob(
  videoUrl: string,
  videoBuffer: ArrayBuffer | undefined,
): Promise<Blob> {
  if (videoBuffer) {
    log.info('Using pre-fetched video buffer', { size: videoBuffer.byteLength })
    return new Blob([videoBuffer], { type: 'video/mp4' })
  }
  // Only from where the parent keeps its media (media-origins.ts).
  if (!isFetchableMedia(videoUrl)) throw new Error('Not an address the editor fetches')
  log.info('Fetching video from:', videoUrl)
  const response = await fetch(videoUrl)
  if (!response.ok) throw new Error(`Fetch failed: ${response.status}`)
  return response.blob()
}

// Extract metadata via worker; canvas dimensions fall back to 1080p
async function probeInputMetadata(blob: Blob, fileName: string) {
  const file = new File([blob], fileName, { type: blob.type || 'video/mp4' })
  const { metadata: workerMeta } = await mediaProcessorService.processMedia(file, file.type)

  const width = 'width' in workerMeta ? workerMeta.width : 1920
  const height = 'height' in workerMeta ? workerMeta.height : 1080
  const sourceFps = workerMeta.type === 'video' ? workerMeta.fps : 30

  return {
    width,
    height,
    fps: roundToNearestAllowedFps(sourceFps),
    inputMeta: {
      codec: workerMeta.type === 'video' ? workerMeta.codec : '',
      width,
      height,
      fps: sourceFps,
    },
  }
}

// Remap old media ids in saved timeline items onto the newly imported media id.
// No saved source survives (saved-sources.ts): an item plays its file from Media.
function remapTimelineItems(
  items: ReadonlyArray<Record<string, unknown>>,
  mediaId: string,
): { items: Array<Record<string, unknown>>; remappedCount: number } {
  // Collect all old media IDs referenced in saved timeline
  const oldMediaIds = new Set<string>()
  for (const item of items) {
    if (item.mediaId) oldMediaIds.add(item.mediaId as string)
  }

  const remapped = items.map((saved) => {
    const item = withoutSavedSources(saved)
    if (item.mediaId && oldMediaIds.has(item.mediaId as string)) return { ...item, mediaId }
    return item
  })
  return { items: remapped, remappedCount: oldMediaIds.size }
}

type StoredProject = NonNullable<Awaited<ReturnType<typeof getProjectDB>>>

// Restore a saved project snapshot's timeline onto the fresh project, remapping
// old media ids to the newly imported media. Answers the restored project, or
// null when there was nothing to restore. It does not make it the open project.
async function restoreTimelineSnapshot(
  event: MessageEvent,
  projectId: string,
  mediaId: string,
): Promise<StoredProject | null> {
  const { projectJson } = event.data.payload
  if (!projectJson) return null

  try {
    const parsed = typeof projectJson === 'string' ? JSON.parse(projectJson) : projectJson
    if (!parsed?.project) return null

    // Snapshots can predate schema bumps (saved by an older editor build). Bring
    // them to the current schema before grafting the timeline onto the fresh
    // project — the fresh project is already at the current version, so the
    // editor's own migration gate never sees this data.
    const snapshot = { ...parsed, project: migrateProject(parsed.project).project }

    const savedTimeline = snapshot.project?.timeline
    if (!savedTimeline?.items) return null

    const { items, remappedCount } = remapTimelineItems(savedTimeline.items, mediaId)
    const restoredTimeline = {
      ...savedTimeline,
      items,
      ...(Array.isArray(savedTimeline.compositions) && {
        compositions: savedTimeline.compositions.map(
          (composition: { items?: Array<Record<string, unknown>> }) => ({
            ...composition,
            items: (composition.items ?? []).map(withoutSavedSources),
          }),
        ),
      }),
    }

    // Update the fresh project with restored timeline in both DB and Zustand store
    await updateProjectDB(projectId, { timeline: restoredTimeline, updatedAt: Date.now() })
    const updatedProject = await getProjectDB(projectId)
    if (updatedProject) {
      useProjectStore.setState({
        projects: useProjectStore
          .getState()
          .projects.map((p) => (p.id === projectId ? updatedProject : p)),
      })
    }
    log.info('Timeline restored from snapshot', {
      projectId,
      remappedMediaIds: remappedCount,
    })
    return updatedProject ?? null
  } catch (e) {
    log.warn('Failed to restore timeline from snapshot, using fresh project', { error: e })
    return null
  }
}

// Makes the fresh project a load built without making it the open one: the
// project open now stays open until the load opens the new one.
async function createLoadedProject(
  data: Parameters<ReturnType<typeof useProjectStore.getState>['createProject']>[0],
) {
  return withoutProjectSwitch(async () => {
    const previous = useProjectStore.getState().currentProject
    try {
      return await useProjectStore.getState().createProject(data)
    } finally {
      useProjectStore.setState({ currentProject: previous })
    }
  })
}

// The load's project becomes the open one, and the editor opens it: the refs
// of the project left name nothing in it.
function openLoadedProject(project: StoredProject | { id: string }) {
  clearImportedRefs()
  useProjectStore.setState({ currentProject: project as StoredProject })
  openEditor(project.id)
}

// Import additional connected assets into the media library (e.g. manual-edit multi-input)
async function importAdditionalAssets(event: MessageEvent, projectId: string) {
  const { additionalFiles } = event.data.payload
  if (!additionalFiles?.length) return

  for (const file of additionalFiles) {
    try {
      const fileBlob = new Blob([file.buffer], { type: file.type })
      await mediaLibraryService.importMediaBlob(fileBlob, projectId, file.name)
    } catch (e) {
      log.warn(`Failed to import additional asset ${file.name}:`, e)
    }
  }
  log.info('Additional assets imported', { count: additionalFiles.length })

  // Refresh media library UI so additional assets appear immediately
  try {
    const { useMediaLibraryStore } = await import('../deps/media-library-contract')
    await useMediaLibraryStore.getState().loadMediaItems()
  } catch (e) {
    log.warn('Failed to refresh media library after additional imports:', e)
  }
}

function handleLoadVideo(event: MessageEvent): Promise<void> {
  // Where the parent keeps its media, taken first: even a load ignored below names it.
  takeMediaOrigins(event.data?.payload?.mediaOrigins)
  // Guard: already importing
  if (useEmbeddedStore.getState().isImporting) {
    log.warn('Import already in progress, ignoring duplicate NODARO_LOAD_VIDEO')
    return Promise.resolve()
  }
  return trackProjectLoad(loadVideo(event))
}

async function loadVideo(event: MessageEvent) {
  const store = useEmbeddedStore.getState()
  store.setIsImporting(true)

  try {
    // Embedded has no folder picker — mount OPFS as the workspace root before any storage op.
    await ensureEmbeddedWorkspaceMounted()

    // Store parent origin for outbound messages
    store.setParentOrigin(event.origin)
    // ...and what Save & Exit hands it. Every NODARO_LOAD_VIDEO says so again;
    // NODARO_RESET_PROJECT leaves it as it is.
    store.setSaveExitMode(resolveSaveExitMode(event.data.payload?.saveExit))

    const { videoUrl, videoBuffer, videoName } = event.data.payload
    if (isEmptyBootPayload(event.data.payload)) {
      // EMPTY BOOT — no primary video: a standalone host opens the editor on a
      // fresh empty project (media bin fills via the parent-bridged Import).
      // Was a hard error before standalone hosts existed.
      const project = await createLoadedProject({
        name: 'Nodaro Edit',
        width: 1920,
        height: 1080,
        fps: 30,
        backgroundColor: '#000000',
      })
      await importAdditionalAssets(event, project.id)
      openLoadedProject(project)
      log.info('Empty-boot: opened a fresh project with no primary video', {
        projectId: project.id,
      })
      return
    }

    const primaryName = resolvePrimaryVideoName(videoName)
    const blob = await fetchPrimaryBlob(videoUrl, videoBuffer)
    const { width, height, fps, inputMeta } = await probeInputMetadata(blob, primaryName)

    // Always create fresh project and import media first
    const project = await createLoadedProject({
      name: 'NodaroCut Edit',
      width,
      height,
      fps,
      backgroundColor: '#000000',
    })

    const media = await mediaLibraryService.importMediaBlob(blob, project.id, primaryName)

    // Only add video to timeline for fresh projects (restored ones already have it)
    const restored = await restoreTimelineSnapshot(event, project.id, media.id)
    if (!restored) {
      store.setPendingVideoImport({ mediaId: media.id })
    }
    store.setInputMetadata(inputMeta)

    await importAdditionalAssets(event, project.id)

    openLoadedProject(restored ?? project)

    log.info('Video import complete, navigating to editor', {
      projectId: project.id,
      mediaId: media.id,
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown import error'
    log.error('Failed to handle NODARO_LOAD_VIDEO:', error)
    postToParent({ type: 'FREECUT_ERROR', payload: { phase: 'import', message } })
  } finally {
    useEmbeddedStore.getState().setIsImporting(false)
  }
}

function handleResetProject() {
  const store = useEmbeddedStore.getState()

  // Re-import with the original video but no project JSON
  // The parent will re-send NODARO_LOAD_VIDEO without projectJson
  log.info('Reset project requested, waiting for fresh NODARO_LOAD_VIDEO')
  // The project open stays open (and keeps its refs) until that load opens another.

  // Clear the importing flag so the next NODARO_LOAD_VIDEO is accepted
  store.setIsImporting(false)
}

/**
 * What the parent can ask of this editor beyond the basics, announced in
 * FREECUT_READY. A parent that reads no capabilities offers none.
 * - `timeline-add`: NODARO_ADD_TO_TIMELINE places a file it imported (named by
 *   its `ref`) on the timeline at the playhead (Studio's Soundtrack popover, D36).
 * - `timeline-read`: NODARO_GET_TIMELINE answers the tracks, items and media.
 * - `playback`: NODARO_PLAYBACK seeks, plays and pauses.
 * - `presence`: NODARO_PRESENCE draws the parent's collaborators over the
 *   editor: named cursors and tinted spans of the timeline.
 * - `presence-targets`: a cursor may point at a named part of the editor
 *   (`target`) and carry a drawn `gesture` (click, drag, type, marquee, lasso,
 *   slide, progress).
 * - `presence-notes-unlogged`: NODARO_PRESENCE { notesUnlogged: true } (the
 *   boolean only) keeps the cursors' notes out of the studio's activity log.
 *   Without it, the editor writes each new note into that log until the parent
 *   has sent a NODARO_ACTIVITY line. With it, the notes are still drawn at the
 *   cursors, the parent's NODARO_ACTIVITY lines are still logged, and no note
 *   is logged from that message on, for the rest of the page, even from a
 *   later message without it. A reload forgets it, so a parent sends it on
 *   every NODARO_PRESENCE (presence-message.ts, activity-log.ts).
 * - `compare`: NODARO_PLAYBACK { action: 'compare', mode, split? } shows the
 *   original media beside the edit, with an Original | Split | Edited control.
 * - `studio-layout`: NODARO_STUDIO lays the editor out as one studio: a work
 *   row of panels with a slot for the parent's side panel (its rect sent back
 *   in FREECUT_STUDIO_SLOT), the timeline across the width, one top bar whose
 *   buttons come back as FREECUT_STUDIO_ACTION, and a status bar; NODARO_ACTIVITY
 *   { lines } adds what the agents did to its activity log.
 * - `studio-host-buttons`: NODARO_STUDIO { hostButtons: [{ id, label }] } adds
 *   up to three of the parent's own buttons to the top bar, before the
 *   side-panel button; a press comes back as FREECUT_STUDIO_ACTION
 *   { action: 'host-button', id, rect: { x, y, width, height } } (the button's
 *   rect in this frame, CSS px).
 *   The rect is in this frame's viewport, so the parent adds its iframe's
 *   getBoundingClientRect() to place a popover in its own page.
 * - `edit-ops`: NODARO_APPLY_OPS applies edit operations as one undo step, and
 *   NODARO_UNDO_EDIT undoes the newest such step (only when the app shell
 *   passed the operations engine in).
 * - `edit-ops-2`: the second set of operations (setCanvas, addMarkers and
 *   removeMarkers, createSequence and removeSequence, replaceMedia, placeMedia,
 *   fitItem, applyLook and removeEffects), with edit-ops.
 * - `captions-word-highlight`: addTranscriptCaptions lights up the spoken word
 *   (`highlight` and per-cue `words`), with edit-ops.
 * - `agent-session`: what a parent's agent needs to edit beside the person,
 *   with edit-ops: the timeline `revision` and the newest undo entries
 *   (NODARO_GET_TIMELINE { withOperations }), with the operation catalogue when
 *   `withOperations` is true; NODARO_APPLY_OPS { expectRevision, batchId,
 *   agent } and NODARO_UNDO_EDIT { batchId } (edit-ops-bridge.ts); an answer to
 *   NODARO_IMPORT_FILES { requestId } (import-answer.ts); and frames rendered
 *   off-screen, NODARO_RENDER_FRAMES → FREECUT_FRAMES (frame-render-bridge.ts).
 *   A parent that sends none of the new fields gets the answers it got before.
 * - `agent-deadline`: with agent-session, NODARO_APPLY_OPS and NODARO_UNDO_EDIT
 *   honour `commitBy` (epoch ms, Date.now() clock): the editor starts no commit
 *   of the edit or undo at or after it, and the answer carries `reason: 'too_late'` with
 *   nothing changed (edit-ops-bridge.ts, commit-deadline.ts). Without
 *   `commitBy` they answer as before.
 * - `media-origins`: NODARO_LOAD_VIDEO { mediaOrigins: ['https://…'] } names
 *   the exact origins the parent keeps its media on; from then on the editor
 *   fetches a parent's media (NODARO_LOAD_VIDEO's `videoUrl`,
 *   NODARO_OPEN_PROJECT's `media[].url`) only from those, over https. Without
 *   it, any https address is fetched, as before (media-origins.ts). A project
 *   a parent hands the editor keeps no saved source on its items: each plays
 *   its file from Media, or shows as missing (saved-sources.ts).
 * - `cloud-project`: the parent saves the project to the person's account and
 *   reopens it on any device.
 *   - FREECUT_PROJECT_CHANGED { revision, projectId } says the project changed
 *     (at most every 500 ms). `projectId` is the editor's own id of the project
 *     the change was made to. The revision counts up from 1 for each open
 *     project and restarts at 0 whenever the open project changes (an open, a
 *     NODARO_LOAD_VIDEO, or the editor sent to another project); a change of
 *     the project left that was not yet announced is then not announced. So a
 *     parent reads and saves the current project before it sends
 *     NODARO_OPEN_PROJECT, NODARO_LOAD_VIDEO or NODARO_RESET_PROJECT.
 *   - NODARO_GET_PROJECT { requestId } answers FREECUT_PROJECT { requestId,
 *     revision, projectId, projectJson, refs }: the project file, the revision
 *     it is current with, and the parent's ref for each media id it imported.
 *     It answers only once the editor shows the open project fully loaded,
 *     waiting up to 10 s (for instance while a NODARO_LOAD_VIDEO runs or the
 *     timeline loads). When it still does not, when no project is open, or
 *     when the file cannot be read, it answers FREECUT_PROJECT { requestId,
 *     revision, projectId, projectJson: null, notReady: true }: nothing to
 *     save now; ask again after the next FREECUT_PROJECT_CHANGED.
 *   - NODARO_OPEN_PROJECT { requestId, projectJson, media: [{ mediaId, ref,
 *     url, name, type }], discardPrevious? } opens a saved project in a fresh
 *     one, fetching each media item from its url (https, or plain http on
 *     localhost or 127.0.0.1 only in a development build; 4 at a time; without credentials;
 *     at most 4 GB each, counted as the file arrives), and answers
 *     FREECUT_PROJECT_OPENED { requestId, ok,
 *     missing, revision, projectId }: the media ids that did not arrive, at
 *     revision 0, and the id the open produced. A successful open discards any
 *     change of the previous project not yet announced.
 *   - While it runs, the editor sends FREECUT_OPEN_PROGRESS { requestId,
 *     fetched, total }: once as it starts (fetched 0), then each time one of
 *     the `total` media files it fetches has settled, arrived or missing.
 *     Nothing in the editor stops the person editing meanwhile, so the parent
 *     covers the editor from sending NODARO_OPEN_PROJECT until
 *     FREECUT_PROJECT_OPENED.
 *   - NODARO_CANCEL_OPEN { requestId } (the open's requestId, from the same
 *     origin) stops a running or waiting open: its fetches are aborted, it is
 *     rolled back as a failed open, and it answers `ok: false, cancelled:
 *     true`. A cancel that arrives once the open has committed does nothing,
 *     and the open answers `ok: true`.
 *   - `ok: false` leaves the previous project open with its content, playhead
 *     and revision, and `projectId` names it (null when the editor holds no
 *     project); a change waiting as the open began, or made while it ran, is
 *     announced once afterwards (possibly when nothing changed). When the
 *     editor had already moved, it reloads that project, so its undo history,
 *     open tab, selection, zoom and scroll start afresh. `reason: 'storage'`
 *     says the browser ran out of storage for the media; the open then fails
 *     rather than leave media missing.
 *   - `discardPrevious: true` asks the editor to delete, once the open has
 *     succeeded, the project that was open before and the media only it used,
 *     from this browser. The parent sets it only when it has the previous
 *     project's latest state saved; without it nothing is deleted, and a
 *     failed open never deletes anything. Every successful open otherwise
 *     keeps a new local copy, with its media downloaded again.
 *   - `projectId` is null whenever the editor holds no project. A parent
 *     refuses to save a project file whose `projectId` is not the one its last
 *     open or load produced: the editor is then on another project. An open
 *     names its id in FREECUT_PROJECT_OPENED. A NODARO_LOAD_VIDEO has no
 *     answer. The id of the project it produced is the `projectId` of the
 *     first FREECUT_PROJECT_CHANGED whose `projectId` differs from the project
 *     open before the load (its revision is 1), or of the first FREECUT_PROJECT
 *     that is not `notReady` and was asked for after the load was sent. A
 *     change of the previous project can still be announced, under the
 *     previous id, before the loaded project opens. A load that restores a
 *     `projectJson` may announce nothing, so ask with NODARO_GET_PROJECT.
 *   - The editor never adds an entry to the browser history, so the parent's
 *     Back and Forward buttons never move it between projects.
 */
const EMBEDDED_CAPABILITIES = [
  'timeline-add',
  'timeline-read',
  'playback',
  'presence',
  'presence-targets',
  'presence-notes-unlogged',
  'compare',
  'studio-layout',
  'studio-host-buttons',
  'cloud-project',
  'media-origins',
] as const

const EDIT_OPS_CAPABILITIES = [
  'edit-ops',
  'edit-ops-2',
  'captions-word-highlight',
  'agent-session',
  'agent-deadline',
] as const

function readyCapabilities(): string[] {
  return [...EMBEDDED_CAPABILITIES, ...(editOpsAvailable() ? EDIT_OPS_CAPABILITIES : [])]
}

// Claim each file's ref at once — before the (async) import — so a request
// that arrives mid-import finds it. Answers how to settle each file's claim,
// one claim per file: two files may carry the same ref.
function claimRefs(files: ReadonlyArray<ImportFile>): SettleImportedRef[] {
  return files.map((file) =>
    typeof file.ref === 'string' && file.ref ? claimImportedRef(file.ref) : () => {},
  )
}

// Files sent while a project is being opened (NODARO_OPEN_PROJECT) or loaded
// (NODARO_LOAD_VIDEO) go into the project that brings in, and their refs are
// claimed once its refs replaced the previous project's. A failed open or load
// answered for itself; the files then go into the project still open.
async function waitForProjectSwitch() {
  for (const running of [openInProgress(), projectLoadInProgress()]) {
    await running?.catch(() => {})
  }
}

// A parent that sent a requestId is answered once, whatever happens below.
async function handleImportFiles(event: MessageEvent) {
  const files = filesOf(event.data.payload)
  const answer = importAnswerFor(event, files)
  try {
    await importFiles(files, answer)
  } finally {
    answer?.send()
  }
}

async function importFiles(files: ImportFile[], answer: ImportAnswer | null) {
  if (files.length === 0) return
  await waitForProjectSwitch()
  const settlers = claimRefs(files)

  try {
    await ensureEmbeddedWorkspaceMounted()

    const projectId = useProjectStore.getState().currentProject?.id
    if (!projectId) {
      log.warn('No current project for NODARO_IMPORT_FILES')
      return
    }

    for (const [index, file] of files.entries()) {
      const outcome = await importFile(file, projectId)
      settlers[index]!(mediaIdOf(outcome))
      answer?.record(index, outcome)
    }
  } finally {
    // Every claim settles, whatever happened above: a request waiting on a ref
    // must never wait forever. Settling an already settled claim does nothing.
    settlers.forEach((settle) => settle(null))
  }

  // Refresh the media library UI (lazy-import to avoid circular deps)
  try {
    const { useMediaLibraryStore } = await import('../deps/media-library-contract')
    await useMediaLibraryStore.getState().loadMediaItems()
  } catch (e) {
    log.warn('Failed to refresh media library after import:', e)
  }
}

// Place a file the parent imported on the timeline at the playhead, and say
// where it went — or why it could not — to the asker, by its own requestId.
async function handleAddToTimeline(event: MessageEvent) {
  const { ref, requestId } = (event.data.payload ?? {}) as { ref?: unknown; requestId?: unknown }
  if (typeof requestId !== 'string') return
  const reply = (type: string, payload: Record<string, unknown>) =>
    window.parent.postMessage({ type, payload: { requestId, ...payload } }, event.origin)
  try {
    const mediaId = typeof ref === 'string' ? await mediaIdForRef(ref) : null
    if (!mediaId) throw new Error('That track is not in Media')
    const placed = await addMediaToTimelineAtPlayhead(mediaId)
    reply('FREECUT_TIMELINE_ADDED', { track: placed.track, at: placed.at })
  } catch (e) {
    log.warn('NODARO_ADD_TO_TIMELINE refused:', e)
    reply('FREECUT_TIMELINE_ADD_FAILED', {
      message: e instanceof Error ? e.message : 'Could not place it',
    })
  }
}

// Inbound message types the embedded editor accepts, each behind the origin allowlist.
const EMBEDDED_MESSAGE_HANDLERS: Record<string, (event: MessageEvent) => void | Promise<void>> = {
  NODARO_LOAD_VIDEO: handleLoadVideo,
  NODARO_RESET_PROJECT: () => handleResetProject(),
  NODARO_IMPORT_FILES: handleImportFiles,
  NODARO_ADD_TO_TIMELINE: handleAddToTimeline,
  NODARO_APPLY_OPS: handleApplyOps,
  NODARO_GET_TIMELINE: handleGetTimeline,
  NODARO_RENDER_FRAMES: handleRenderFrames,
  NODARO_GET_PROJECT: handleGetProject,
  NODARO_OPEN_PROJECT: handleOpenProject,
  // Not queued behind the open it cancels: the open holds the request queue.
  NODARO_CANCEL_OPEN: handleCancelOpen,
  NODARO_PLAYBACK: handlePlayback,
  NODARO_UNDO_EDIT: handleUndoEdit,
  NODARO_PRESENCE: handlePresence,
  NODARO_STUDIO: handleStudio,
  NODARO_ACTIVITY: (event) => handleActivity(event),
}

function handleMessage(event: MessageEvent) {
  const type = event.data?.type
  const handler =
    typeof type === 'string' && Object.hasOwn(EMBEDDED_MESSAGE_HANDLERS, type)
      ? EMBEDDED_MESSAGE_HANDLERS[type]
      : undefined
  if (!handler) return

  // Commands come from the page that frames this editor, and from no other window.
  if (event.source !== window.parent) return

  if (!isAllowedOrigin(event.origin)) {
    log.warn(`Rejected ${type} from disallowed origin:`, event.origin)
    return
  }

  void handler(event)
}

export function initEmbeddedMessageHandler(deps: EmbeddedMessageHandlerDeps) {
  openEditor = deps.openEditor
  setOpenProjectEditor(deps.openEditor, deps.saveLocation)
  setEditOpsLoader(deps.loadEditOps ?? null)
  openOnEditWorkspace()
  // Warm the OPFS workspace mount so it's ready before the parent sends a video.
  void ensureEmbeddedWorkspaceMounted()
  window.addEventListener('message', handleMessage)
  startProjectChangeAnnouncements()
  // Signal readiness to parent (uses '*' because parent origin unknown yet, no sensitive payload)
  // — with what this editor can do beyond the basics (EMBEDDED_CAPABILITIES).
  window.parent.postMessage({ type: 'FREECUT_READY', capabilities: readyCapabilities() }, '*')
  log.info('Embedded message handler initialized, FREECUT_READY sent')
}
