export type PatchLineKind = 'header' | 'hunk' | 'added' | 'removed' | 'context'

export interface PatchLine {
  kind: PatchLineKind
  text: string
}

/**
 * A unified diff (git's, a/ and b/ prefixes) split into lines, each named by
 * what it is. A line's sign is only read inside a hunk, so a file header's
 * `--- a/x` and `+++ b/x` are headers while a removed `-- x` is a removal.
 */
export function patchLines(patch: string): PatchLine[] {
  const raw = patch.split('\n')
  if (raw.at(-1) === '') raw.pop()

  let inHunk = false
  return raw.map((text) => {
    if (text.startsWith('diff --git ')) {
      inHunk = false
      return { kind: 'header', text }
    }
    if (text.startsWith('@@')) {
      inHunk = true
      return { kind: 'hunk', text }
    }
    if (!inHunk) return { kind: 'header', text }
    if (text.startsWith('+')) return { kind: 'added', text }
    if (text.startsWith('-')) return { kind: 'removed', text }
    return { kind: 'context', text }
  })
}
