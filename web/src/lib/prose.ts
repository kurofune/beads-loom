/**
 * Agents write bead prose as long lines separated by single newlines, which
 * markdown joins into one unbroken block. When a text has no blank line
 * between two non-empty lines and no code fence, each non-empty line becomes
 * its own paragraph; any other text is returned unchanged apart from its line
 * endings (CRLF and lone CR become LF), so prose already written as markdown
 * renders exactly as before. Blank lines at the very start or end do not
 * count. Only the rendering sees the result: the stored text and the editor
 * keep the original.
 */
export function linesAsParagraphs(text: string): string {
  const normalized = text.replace(/\r\n?/g, '\n')
  if (/\n[ \t]*\n/.test(normalized.trim()) || normalized.includes('```')) return normalized
  return normalized
    .split('\n')
    .filter((line) => line.trim() !== '')
    .join('\n\n')
}
