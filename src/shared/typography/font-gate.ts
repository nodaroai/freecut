/**
 * The font gate for a render with no preview mounted (the headless harness,
 * frames rendered for a parent page): load the families its text needs, then
 * wait until the canvas really draws with them.
 */
import { ensureFontsLoaded } from './font-loader'

// Weights spanning the families text commonly uses (medium 500 / bold 700 /
// heavy 800) plus 400/600 for safety. The editor preloads fonts via React
// preview mounts; a render with none of those mounted loads them here.
const RENDER_FONT_WEIGHTS = [400, 500, 600, 700, 800]

// Glyph-rich probe: Latin + Cyrillic + digits, so a family that only ships a
// partial subset cannot pass on a handful of shared glyphs.
const PROBE = 'HAMBURGEFONTSIVЖЯЦЩ0123456789'
const GENERICS = ['monospace', 'serif'] as const

interface Face {
  family: string
  weight: number
  /** Passes in a row that measured it applied. */
  streak: number
}

const STABLE_PASSES = 2
const PASS_GAP_MS = 60
/**
 * The longest wait for the page's other font loads to settle: `ready` covers
 * every load in the document, not only these faces, which are already loaded.
 */
const READY_WAIT_MS = 300

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** Until the document's font loads settle (no timer), or `deadline`. */
async function settledFontLoads(deadline: number): Promise<void> {
  const ready = document.fonts?.ready
  if (!ready) return
  let timer: ReturnType<typeof setTimeout> | undefined
  await Promise.race([
    ready,
    new Promise((resolve) => {
      timer = setTimeout(resolve, Math.max(0, deadline - Date.now()))
    }),
  ])
  clearTimeout(timer)
}

/**
 * Block until the requested families are actually being APPLIED by the canvas
 * text renderer, not merely until their FontFace promises settled. Answers the
 * `family:weight` pairs that never applied within `timeoutMs`.
 *
 * Why this exists. `ensureFontsLoaded` awaits `document.fonts.load(...)`, and
 * that is not sufficient: Chrome resolves those promises a beat before the
 * export canvas starts picking the face up, so the first frames rasterise with
 * the fallback family. It is silent — no error, no warning, correct-looking
 * output — and it only shows up as geometry.
 *
 * Measured on the channel opener (2026-07-27): `dumpLayout` reported the word
 * "ИИ АГЕНТЫ" at 549.8px, while the render drew it at 575px for the first ~45
 * frames and 551px afterwards, i.e. 4.6% wider glyphs for the first 1.8s. The
 * switch frame MOVED WITH RENDER SPEED (frame 45 at --quality high, frame 29 at
 * --quality low), which is what proves it is a race rather than a fixed offset.
 *
 * Detection is by metrics, because that is the only thing that reflects what the
 * canvas will really draw: a loaded-but-not-yet-applied family measures exactly
 * like the generic fallback it is stacked on. We compare against two different
 * generics so a family that happens to match one of them cannot fool the check.
 *
 * Every family and weight is checked in the same passes, one short wait
 * between passes however many there are: a hidden tab runs a timer at most
 * about once a second, so one wait per face would add up. Before the first
 * pass it waits briefly (at most READY_WAIT_MS) for the Font Loading API
 * (`document.fonts.ready`), which needs no timer when the loads settle. It
 * never waits on animation frames, which a hidden tab does not run; the
 * headless harness adds its own one-frame settle after it. A face that has
 * not measured applied twice in a row by the deadline is named.
 *
 * With `minSettlePerFaceMs` (the headless harness) it checks one face at a
 * time instead, waiting that long between each face's passes, and does not
 * wait on `document.fonts.ready`.
 */
export async function awaitFontsApplied(
  families: readonly string[],
  weights: readonly number[],
  timeoutMs = 8000,
  options: { minSettlePerFaceMs?: number } = {},
): Promise<string[]> {
  if (families.length === 0 || typeof document === 'undefined') return []

  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d')
  if (!ctx) return []

  const deadline = Date.now() + timeoutMs
  const measure = (font: string): number => {
    ctx.font = font
    return ctx.measureText(PROBE).width
  }
  // A family still falling back measures identically to the generic it is
  // stacked on. Differing from BOTH generics means the face is really in use.
  const isApplied = ({ family, weight }: Face): boolean =>
    GENERICS.every(
      (generic) =>
        measure(`${weight} 100px "${family}", ${generic}`) !==
        measure(`${weight} 100px ${generic}`),
    )

  const faces: Face[] = [...new Set(families)].flatMap((family) => {
    const bare = family.replace(/^["']|["']$/g, '')
    return weights.map((weight) => ({ family: bare, weight, streak: 0 }))
  })
  const unsettled =
    options.minSettlePerFaceMs === undefined
      ? await settleTogether(faces, isApplied, deadline)
      : await settleOneAtATime(faces, isApplied, deadline, options.minSettlePerFaceMs)
  return unsettled.map((face) => `${face.family}:${face.weight}`)
}

/**
 * Checks every face in the same passes, a short wait apart; answers the faces
 * that have not measured applied twice in a row by `deadline`.
 *
 * Two consecutive passes, not one: a single pass flips true the moment the
 * face lands in the font cache while the raster path can still be a beat
 * behind — measured as the switch merely MOVING EARLIER (frame 44 -> ~22)
 * rather than disappearing. Requiring the metric to hold across a gap covers
 * the raster path.
 */
async function settleTogether(
  faces: Face[],
  isApplied: (face: Face) => boolean,
  deadline: number,
): Promise<Face[]> {
  await settledFontLoads(Math.min(deadline, Date.now() + READY_WAIT_MS))
  let pending = faces
  for (;;) {
    for (const face of pending) face.streak = isApplied(face) ? face.streak + 1 : 0
    pending = pending.filter((face) => face.streak < STABLE_PASSES)
    if (pending.length === 0 || Date.now() >= deadline) return pending
    await pause(Math.min(PASS_GAP_MS, Math.max(0, deadline - Date.now())))
  }
}

/**
 * Checks one face at a time until it measures applied twice in a row,
 * `settleMs` apart; answers the faces that had not by `deadline`.
 */
async function settleOneAtATime(
  faces: Face[],
  isApplied: (face: Face) => boolean,
  deadline: number,
  settleMs: number,
): Promise<Face[]> {
  for (const face of faces) {
    for (;;) {
      face.streak = isApplied(face) ? face.streak + 1 : 0
      if (face.streak >= STABLE_PASSES || Date.now() >= deadline) break
      await pause(settleMs)
    }
  }
  return faces.filter((face) => face.streak < STABLE_PASSES)
}

/**
 * Load `families` at every render weight, then wait until they are applied.
 * Answers the `family:weight` pairs still drawn with a fallback family.
 */
export async function loadFontsForRender(
  families: readonly string[],
  options: { timeoutMs?: number; minSettlePerFaceMs?: number } = {},
): Promise<string[]> {
  if (families.length === 0) return []
  // Without this the Canvas text renderer draws with an unregistered family and
  // Chrome silently falls back to a generic sans-serif. No-ops offline.
  await ensureFontsLoaded([...families], RENDER_FONT_WEIGHTS)
  return awaitFontsApplied(families, RENDER_FONT_WEIGHTS, options.timeoutMs, {
    minSettlePerFaceMs: options.minSettlePerFaceMs,
  })
}
