// @vitest-environment node

// A missing file's saved id is kept aside by a project's open and read again
// only by the next open: no module that turns a media id into a file reads it.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

function sourceFiles(dir: string, into: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) sourceFiles(path, into)
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name)) into.push(path)
  }
  return into
}

/** Every module that names the kept field, and why. */
const ALLOWED: Readonly<Record<string, string>> = {
  'src/shared/projects/kept-media-id.ts': 'names it, and drops it when a clip is given a file',
  'src/features/embedded/services/project-values.ts':
    'keeps it on an open, and reads it on the next',
  'src/features/embedded/services/embedded-message-handler.ts':
    'counts it among the ids a load reads as its video',
  'src/features/embedded/services/op-addresses.ts': 'refuses it in an operation',
  'src/app/embedded-ops/item-sources.ts': 'drops it when an operation gives a clip a file',
  'src/app/embedded-ops/replace-media.ts': 'drops it when a clip is given another file',
  'src/features/media-library/stores/media-relinking-actions.ts':
    'drops it when a clip is relinked',
}

describe('the saved id of a missing file', () => {
  it('is named only where it is kept, read by the next open, refused or dropped: never by a module that turns a media id into a file', () => {
    const naming = sourceFiles('src')
      .filter((path) =>
        /\bmissingMediaId\b|KEPT_MEDIA_ID_FIELD|withoutKeptMediaId/.test(
          readFileSync(path, 'utf8'),
        ),
      )
      .sort()
    expect(naming).toEqual(Object.keys(ALLOWED).sort())
    const literal = sourceFiles('src').filter((path) =>
      /\bmissingMediaId\b/.test(readFileSync(path, 'utf8')),
    )
    expect(literal).toEqual(['src/shared/projects/kept-media-id.ts'])
  })
})
