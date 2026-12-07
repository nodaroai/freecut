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
 * It waits on timers only, never on animation frames, which a hidden tab does
 * not run; the headless harness adds its own one-frame settle after it.
 */
export async function awaitFontsApplied(
  families: readonly string[],
  weights: readonly number[],
  timeoutMs = 8000,
): Promise<string[]> {
  const unresolved: string[] = []
  if (families.length === 0 || typeof document === 'undefined') return unresolved

  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d')
  if (!ctx) return unresolved

  const deadline = Date.now() + timeoutMs
  const measure = (font: string): number => {
    ctx.font = font
    return ctx.measureText(PROBE).width
  }

  for (const family of new Set(families)) {
    const bare = family.replace(/^["']|["']$/g, '')
    for (const weight of weights) {
      if (!(await waitForFaceApplied(measure, bare, weight, deadline))) {
        unresolved.push(`${bare}:${weight}`)
      }
    }
  }
  return unresolved
}

/**
 * True once ONE family+weight measurably differs from the generics it is
 * stacked on, twice in a row.
 *
 * Two consecutive passes, not one: a single pass flips true the moment the face
 * lands in the font cache while the raster path can still be a beat behind —
 * measured as the switch merely MOVING EARLIER (frame 44 -> ~22) rather than
 * disappearing. Requiring the metric to hold across a gap covers the raster path.
 */
async function waitForFaceApplied(
  measure: (font: string) => number,
  family: string,
  weight: number,
  deadline: number,
): Promise<boolean> {
  const STABLE_PASSES = 2
  // A family still falling back measures identically to the generic it is stacked
  // on. Differing from BOTH generics means the face is really in use.
  const isApplied = (): boolean =>
    GENERICS.every(
      (generic) =>
        measure(`${weight} 100px "${family}", ${generic}`) !==
        measure(`${weight} 100px ${generic}`),
    )

  let streak = 0
  while (streak < STABLE_PASSES) {
    streak = isApplied() ? streak + 1 : 0
    if (streak >= STABLE_PASSES) return true
    if (Date.now() >= deadline) return false
    await new Promise((resolve) => setTimeout(resolve, 60))
  }
  return true
}

/**
 * Load `families` at every render weight, then wait until they are applied.
 * Answers the `family:weight` pairs still drawn with a fallback family.
 */
export async function loadFontsForRender(
  families: readonly string[],
  timeoutMs?: number,
): Promise<string[]> {
  if (families.length === 0) return []
  // Without this the Canvas text renderer draws with an unregistered family and
  // Chrome silently falls back to a generic sans-serif. No-ops offline.
  await ensureFontsLoaded([...families], RENDER_FONT_WEIGHTS)
  return awaitFontsApplied(families, RENDER_FONT_WEIGHTS, timeoutMs)
}
