/**
 * One line per edit operation the embedded editor runs for its parent
 * (NODARO_APPLY_OPS): its fields and what it does. A parent asks for it with
 * NODARO_GET_TIMELINE { withOperations: true } and gets it as
 * FREECUT_TIMELINE.operations, so an agent can build a batch without reading
 * the editor's source.
 *
 * The keys are exactly the operations the engine runs: the headless engine's
 * (`src/headless/edit-ops.ts`) and the fork's own (`../embedded-edit-ops.ts`).
 * A missing or extra key fails the type check.
 */
import type { OperationEntry } from '@/features/embedded/services/edit-ops-bridge'
import type { EditOperationName } from '@/headless/edit-op-support'
import type { ForkOperationName } from '../embedded-edit-ops'

type OperationName = EditOperationName | ForkOperationName

const CATALOG: Record<OperationName, Omit<OperationEntry, 'op'>> = {
  addText: {
    fields:
      'optional: text, from (timeline frame, default 0), durationInFrames (default 90), trackId (a video track), color (hex), fontSize (default 80), fontFamily, fontWeight, textAlign, verticalAlign, label, id',
    does: 'Adds a text item on a video track (the first one when no trackId is given); answers { id }.',
  },
  addItem: {
    fields:
      "item (a whole timeline item: type, trackId, from and durationInFrames in frames, plus the fields of its type; id optional; a video, audio, image or lottie item names its file in Media by mediaId, or by the operation's ref; no source field such as src, a url or a path)",
    does: 'Adds a timeline item as given, its file found in Media; answers { id }.',
  },
  updateItem: {
    fields:
      'id (item id), updates (the item fields to change, e.g. { from, durationInFrames } in frames, { volume } in dB; a new mediaId names a file in Media; no source field such as src, a url or a path)',
    does: 'Changes fields of an existing item in place; a new mediaId or isReversed drops a prepared reverse; answers { id }.',
  },
  moveItem: {
    fields: 'id (item id), from (new start, timeline frame); optional: trackId (destination track)',
    does: 'Moves an item to a new start frame, and onto another track when one is given; answers { id, from }.',
  },
  removeItems: {
    fields: 'ids (item ids)',
    does: 'Removes exactly the items named, never their linked sound or captions; answers { removed }.',
  },
  split: {
    fields: 'id (item id), frame (timeline frame strictly inside the item)',
    does: 'Splits an item at a timeline frame, with its linked sound if linked selection is on; answers { leftId, rightId }.',
  },
  trimStart: {
    fields:
      'id (item id), amount (frames; positive moves the start later, negative moves it earlier)',
    does: 'Trims or extends an item (and its linked sound) at its start, within its media and neighbours; answers { id }.',
  },
  trimEnd: {
    fields: 'id (item id), amount (frames; positive lengthens the item, negative shortens it)',
    does: 'Extends or trims an item (and its linked sound) at its end, within its media and the next item; answers { id }.',
  },
  addTransition: {
    fields:
      'leftClipId, rightClipId (two clips meeting at a cut); optional: durationInFrames, presentation (e.g. fade, wipe, glitch), direction (from-left|from-right|from-top|from-bottom), alignment (0-1), timing, properties',
    does: 'Adds a transition at the cut between two clips; answers { added, id, presentation }, keep the id to change it.',
  },
  updateTransition: {
    fields:
      'id (transition id); optional, at least one: durationInFrames, presentation, direction, timing, alignment (0-1), properties',
    does: 'Changes a transition, refused when the duration or alignment does not fit the clip handles; answers { id }.',
  },
  removeTransition: {
    fields: 'id (transition id)',
    does: 'Removes a transition; answers { id }.',
  },
  addTrack: {
    fields:
      'optional: kind (video or audio, default video), order (lower is higher on screen; default on top for video, at the bottom for audio)',
    does: 'Adds an empty track; answers { trackId, name }.',
  },
  addClip: {
    fields:
      'mediaId or ref; optional: from (timeline frame, default 0), trackId, durationInFrames (default the whole file, 150 for an image)',
    does: 'Places a media file as a clip, a video with its linked sound; answers { created: [{ id, type }] }.',
  },
  addKeyframe: {
    fields:
      'itemId, property (x, y, width, height, rotation, opacity, volume, …), frame (counted from the item start), value; optional: easing (linear, ease-in, ease-out, ease-in-out, hold, cubic-bezier, spring), easingConfig',
    does: 'Adds a keyframe to one property of an item; answers { keyframeId }.',
  },
  removeKeyframes: {
    fields: 'itemId, property',
    does: 'Removes every keyframe of one property of an item; answers { itemId, property }.',
  },
  setTransformParent: {
    fields:
      'id (child item id), parentItemId (item id, or null to detach); optional: behavior (preserve-world|snap-to-parent|restore-local), frame (timeline frame, default the child start)',
    does: 'Attaches the transform of an item to another item, or detaches it; answers { id, parentItemId }.',
  },
  addEffect: {
    fields:
      'itemId, and either effect ({ type: gpu-effect, gpuEffectType, params }) or gpuEffectType (e.g. gpu-saturation) with optional params',
    does: 'Adds a GPU effect to an item; answers { itemId } only, so read the timeline for the new effect id.',
  },
  removeEffect: {
    fields: 'itemId, effectId',
    does: 'Removes one effect from an item; answers { itemId, effectId }.',
  },
  setTransform: {
    fields:
      'id (item id), transform ({ x, y as px offsets from the canvas center, width, height in px, rotation in degrees, opacity 0-1, anchorX, anchorY, cornerRadius, flipHorizontal, flipVertical })',
    does: 'Sets the position, size, rotation or opacity of an item; answers { id }.',
  },
  removeSourceRanges: {
    fields: 'mediaId or ref, ranges ([{ start, end }] in source seconds)',
    does: 'Cuts those seconds of a file out of every clip of it and closes the gaps; answers { removedRangeCount, removedItemCount }.',
  },
  duplicateItems: {
    fields: 'ids (video or image clip ids)',
    does: 'Copies picture clips, muted, onto one track above the footage at the same place; answers { trackId, copies: [{ of, id }] }.',
  },
  splitItems: {
    fields:
      'ids (clip ids), frames (timeline frames; a frame at a clip edge or inside no named clip is skipped)',
    does: 'Splits the named clips, and their linked sound, at each frame; answers { splits }, how many were made.',
  },
  addTranscriptCaptions: {
    fields:
      'mediaId or ref, cues ([{ text, start, end, words? }] in media seconds); optional: stylePresetId, highlight ({ color } hex, lights up each word of a cue: words [{ text, start, end }])',
    does: 'Captions every clip of a file from transcript cues; answers { insertedItemCount, ids }.',
  },
  placeAudio: {
    fields:
      'mediaId or ref (an audio file); optional: from (timeline frame, default 0), durationInFrames (up to the file length), volumeDb (dB), fadeOutSeconds, newTrack (true for a new track), label',
    does: 'Puts an audio file on a free audio track, or a new one below; answers { id, trackId, from, durationInFrames }.',
  },
  placeMedia: {
    fields:
      'mediaId or ref, from (timeline frame); optional: durationInFrames, sourceStartSeconds, trackId or newTrack (above|below), syncLock, volumeDb (audio only), fadeInSeconds, fadeOutSeconds, fit (cover|contain), label',
    does: 'Places an image, a video without its sound, or an audio file at a frame; answers { id, trackId, from, durationInFrames }.',
  },
  fitItem: {
    fields: 'id (item id), durationInFrames (new length in frames); optional: fadeOutSeconds',
    does: 'Trims or extends an item to a length (up to its media) and resets its fade-out if given; answers { id, durationInFrames }.',
  },
  replaceMedia: {
    fields: 'fromMediaId (the file the clips use now), toMediaId or toRef (the new file)',
    does: 'Puts another file under every clip of one, keeping their places and source ranges (a reversed clip stays reversed); answers { ids }.',
  },
  setCanvas: {
    fields: 'width (320-7680 px), height (240-4320 px); both rounded to even',
    does: 'Sets the frame size of the project; answers { width, height }.',
  },
  addMarkers: {
    fields:
      'markers ([{ frame, label?, color? }]; frame is a timeline frame, color a hex such as #FFB020)',
    does: 'Adds timeline markers; answers { ids }.',
  },
  removeMarkers: {
    fields: 'ids (marker ids), or all: true',
    does: 'Removes the named markers, or every marker; answers { removed }.',
  },
  createSequence: {
    fields:
      'name, pieces ([{ mediaId or ref, sourceStart, sourceEnd (seconds), transform? { x, y, width, height } (px, x and y from the canvas center) }]); optional: width, height (px, default the project size)',
    does: 'Adds a timeline tab with the pieces back to back; the open tab stays open; answers { sequenceId, durationInFrames }.',
  },
  removeSequence: {
    fields: 'sequenceId',
    does: 'Deletes a timeline tab that is not open, with any clips of it; answers { sequenceId }.',
  },
  applyLook: {
    fields: 'mediaId or ref, look (warm, cool, vivid or bw); optional: amount (0-1, default 1)',
    does: 'Adds a color look to every picture clip of a file; answers { effects: [{ itemId, effectId }] }.',
  },
  removeEffects: {
    fields: 'effects ([{ itemId, effectId }])',
    does: 'Removes the named effects from their items; answers { removed }.',
  },
  blurItems: {
    fields: 'ids (video or image clip ids), radius (0 to 50; 0 takes the blur off)',
    does: 'Blurs picture clips, replacing any blur they had; answers { effects: [{ itemId, effectId }] }.',
  },
}

/** Every operation the editor runs, in a stable order. */
export const OPERATION_CATALOG: readonly OperationEntry[] = Object.entries(CATALOG).map(
  ([op, entry]) => ({ op, ...entry }),
)
