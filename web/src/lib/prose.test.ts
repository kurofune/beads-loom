import { describe, expect, it } from 'vitest'
import { linesAsParagraphs } from './prose'

describe('linesAsParagraphs', () => {
  it('makes each line of a text with no blank line its own paragraph', () => {
    expect(linesAsParagraphs('First finding.\nSecond finding.\nThird finding.')).toBe(
      'First finding.\n\nSecond finding.\n\nThird finding.',
    )
  })

  it('drops whitespace-only lines rather than making empty paragraphs', () => {
    expect(linesAsParagraphs('One.\nTwo.\n')).toBe('One.\n\nTwo.')
  })

  it('leaves a text that has a blank line unchanged', () => {
    const text = 'Intro line\ncontinues here.\n\nSecond paragraph.'
    expect(linesAsParagraphs(text)).toBe(text)
  })

  it('treats a whitespace-only line as a blank line', () => {
    const text = 'Intro line\ncontinues here.\n  \nSecond paragraph.'
    expect(linesAsParagraphs(text)).toBe(text)
  })

  it('leaves a text that has a code fence unchanged', () => {
    const text = 'Run this:\n```\nmake test\n```\nthen check the output.'
    expect(linesAsParagraphs(text)).toBe(text)
  })

  it('returns an empty string unchanged', () => {
    expect(linesAsParagraphs('')).toBe('')
  })

  it('keeps a single line, sentences and all, as one paragraph', () => {
    const text = 'One sentence. Another sentence. A third one.'
    expect(linesAsParagraphs(text)).toBe(text)
  })

  it('treats a CRLF blank line as a blank line, changing only the line endings', () => {
    expect(linesAsParagraphs('First\r\ncontinuation\r\n\r\nLast')).toBe('First\ncontinuation\n\nLast')
  })

  it('splits CRLF and lone CR lines like LF lines', () => {
    expect(linesAsParagraphs('One.\r\nTwo.\rThree.')).toBe('One.\n\nTwo.\n\nThree.')
  })

  it('ignores blank lines at the very start or end of the text', () => {
    expect(linesAsParagraphs('First\ncontinuation\n\n')).toBe('First\n\ncontinuation')
    expect(linesAsParagraphs('\r\n\r\nFirst\r\ncontinuation')).toBe('First\n\ncontinuation')
  })
})
