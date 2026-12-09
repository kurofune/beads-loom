import { describe, expect, it } from 'vitest'
import { patchLines } from './patch'

describe('patchLines', () => {
  it('names headers, hunks, additions, removals and context, reading signs only inside a hunk', () => {
    const patch = [
      'diff --git a/a.txt b/a.txt',
      'index 1111111..2222222 100644',
      '--- a/a.txt',
      '+++ b/a.txt',
      '@@ -1,3 +1,3 @@',
      ' keep',
      '--- was a dashed line',
      '+++ is a plussed line',
      '\\ No newline at end of file',
      'diff --git a/b.bin b/b.bin',
      'Binary files a/b.bin and b/b.bin differ',
      '',
    ].join('\n')

    expect(patchLines(patch).map((line) => [line.kind, line.text])).toEqual([
      ['header', 'diff --git a/a.txt b/a.txt'],
      ['header', 'index 1111111..2222222 100644'],
      ['header', '--- a/a.txt'],
      ['header', '+++ b/a.txt'],
      ['hunk', '@@ -1,3 +1,3 @@'],
      ['context', ' keep'],
      ['removed', '--- was a dashed line'],
      ['added', '+++ is a plussed line'],
      ['context', '\\ No newline at end of file'],
      ['header', 'diff --git a/b.bin b/b.bin'],
      ['header', 'Binary files a/b.bin and b/b.bin differ'],
    ])
  })

  it('reads an empty patch as no lines', () => {
    expect(patchLines('')).toEqual([])
  })
})
