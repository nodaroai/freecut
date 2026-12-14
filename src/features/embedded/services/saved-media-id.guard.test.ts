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

describe('the saved id of a missing file', () => {
  it('is named only by the rule and read only by the two ways a parent’s project is opened', () => {
    const readers = sourceFiles('src')
      .filter((path) => /\bmissingMediaId\b|SAVED_MEDIA_ID_FIELD/.test(readFileSync(path, 'utf8')))
      .sort()
    expect(readers).toEqual([
      'src/features/embedded/services/embedded-message-handler.ts',
      'src/features/embedded/services/op-addresses.ts',
      'src/features/embedded/services/project-values.ts',
    ])
    const named = sourceFiles('src').filter((path) =>
      /\bmissingMediaId\b/.test(readFileSync(path, 'utf8')),
    )
    expect(named).toEqual(['src/features/embedded/services/op-addresses.ts'])
  })
})
