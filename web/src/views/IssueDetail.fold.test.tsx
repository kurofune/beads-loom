import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import type { IssueDetail as Detail } from '@/api/types'
import { ToastProvider } from '@/components/Toast'
import { IssueDetail } from './IssueDetail'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const mocked = vi.hoisted(() => ({ detail: undefined as unknown }))

vi.mock('@/api/hooks', () => ({
  useIssue: () => ({ data: mocked.detail, isLoading: false, error: null, refetch: vi.fn() }),
  useProjects: () => ({ data: [] }),
  useIssueCommits: () => ({ data: undefined }),
}))
vi.mock('@/api/mutations', () => ({
  useReopenIssue: () => ({ mutate: vi.fn(), isPending: false }),
  usePatchIssue: () => ({ mutate: vi.fn(), isPending: false }),
}))
vi.mock('@/components/Live', () => ({ useInteractionLock: () => undefined }))
vi.mock('@/lib/recent', () => ({ rememberIssue: () => undefined }))
vi.mock('@/components/CommentComposer', () => ({ CommentComposer: () => null }))
vi.mock('@/components/CloseDialog', () => ({ CloseDialog: () => null }))
vi.mock('@/components/EditMenu', () => ({ EditMenu: () => null }))
vi.mock('@/components/IssueCommits', () => ({ IssueCommits: () => null }))

const longNotes = Array.from(
  { length: 18 },
  (_, i) => `Finding ${i + 1}: the run read the config twice and wrote the summary before the check finished.`,
).join('\n')

const ticket: Detail = {
  id: 'loom-fold',
  title: 'Fold fixture',
  type: 'task',
  status: 'open',
  priority: 2,
  assignee: '',
  labels: [],
  estimate: null,
  created: '2026-08-01T00:00:00Z',
  updated: '2026-08-03T00:00:00Z',
  closed: null,
  due: null,
  deferUntil: null,
  ready: true,
  missingAcceptance: false,
  missingCloseReason: false,
  pinned: false,
  notReady: null,
  depCounts: { blockedBy: 0, blocks: 0 },
  parent: null,
  childStats: null,
  lastActivity: null,
  lease: { state: 'none', heartbeatAt: null, expiresAt: null },
  activity: null,
  isContainer: false,
  health: null,
  description: 'A short description.',
  acceptanceCriteria: 'First criterion\nSecond criterion',
  design: '',
  notes: longNotes,
  closeReason: '',
  owner: '',
  deps: { blocks: [], blockedBy: [], children: [], discoveredFrom: [], followUps: [], parent: null },
  comments: [],
  events: [],
  timing: { statusSince: null, firstStartedAt: null, closedAt: null, attempts: 0 },
}

const PARAGRAPH_PX = 40

let root: Root | undefined

afterEach(() => {
  if (root) act(() => root?.unmount())
  root = undefined
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

/** jsdom has no layout: give every element the height of its paragraphs. */
function layOutByParagraphs() {
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.querySelectorAll('p').length * PARAGRAPH_PX
  })
}

function render(detail: Detail, id = detail.id) {
  mocked.detail = detail
  const container = document.createElement('div')
  document.body.append(container)
  root ??= createRoot(container)
  act(() => {
    root?.render(
      <ToastProvider>
        <IssueDetail project="loom" id={id} onClose={vi.fn()} onNavigate={vi.fn()} />
      </ToastProvider>,
    )
  })
  return document.body
}

function section(container: HTMLElement, legend: string): HTMLElement {
  const found = [...container.querySelectorAll('section')].find(
    (candidate) => candidate.querySelector('.legend')?.textContent === legend,
  )
  if (!(found instanceof HTMLElement)) throw new Error(`${legend} section not found`)
  return found
}

function foldButton(scope: HTMLElement): HTMLButtonElement | undefined {
  return [...scope.querySelectorAll<HTMLButtonElement>('button')].find((button) =>
    /^show (all|less)$/.test(button.textContent ?? ''),
  )
}

it('renders each line of notes with no blank line as its own paragraph', () => {
  const notes = section(render(ticket), 'Notes')
  const paragraphs = [...notes.querySelectorAll('.prose-loom > p')].map((p) => p.textContent)
  expect(paragraphs).toEqual(longNotes.split('\n'))
})

it('renders a description with a blank line as markdown always did', () => {
  const description = 'First line\njoined to it.\n\nA second paragraph.'
  const field = section(render({ ...ticket, description }), 'Description')
  expect([...field.querySelectorAll('.prose-loom > p')].map((p) => p.textContent)).toEqual([
    'First line\njoined to it.',
    'A second paragraph.',
  ])
})

it('renders a design with a code fence as markdown always did', () => {
  const design = 'Run:\n```\nmake test\n```'
  const field = section(render({ ...ticket, design }), 'Design')
  expect(field.querySelectorAll('.prose-loom > p')).toHaveLength(1)
  expect(field.querySelector('pre')?.textContent).toBe('make test\n')
})

it('folds a long notes field behind show all, expands it and folds it again', () => {
  layOutByParagraphs()
  const notes = section(render(ticket), 'Notes')
  const button = foldButton(notes)
  if (!button) throw new Error('show all button not found')
  const region = document.getElementById(button.getAttribute('aria-controls') ?? '')
  if (!region) throw new Error('fold region not found')

  expect(button.textContent).toBe('show all')
  expect(button.getAttribute('aria-expanded')).toBe('false')
  expect(button.type).toBe('button')
  expect(region.classList.contains('prose-fold')).toBe(true)
  expect(region.style.maxHeight).toBe('232px')

  act(() => button.click())
  expect(button.textContent).toBe('show less')
  expect(button.getAttribute('aria-expanded')).toBe('true')
  expect(region.classList.contains('prose-fold')).toBe(false)
  expect(region.style.maxHeight).toBe('')

  act(() => button.click())
  expect(button.textContent).toBe('show all')
  expect(button.getAttribute('aria-expanded')).toBe('false')
  expect(region.classList.contains('prose-fold')).toBe(true)
})

it('expands a folded notes field when focus moves to a link inside it', () => {
  layOutByParagraphs()
  const notes = `${longNotes}\nVerified at [the run log](https://example.com/run/42).`
  const field = section(render({ ...ticket, notes }), 'Notes')
  const button = foldButton(field)
  const link = field.querySelector<HTMLAnchorElement>('a[href="https://example.com/run/42"]')
  if (!button || !link) throw new Error('fold button or link not found')
  const region = document.getElementById(button.getAttribute('aria-controls') ?? '')
  expect(button.getAttribute('aria-expanded')).toBe('false')

  act(() => link.focus())
  expect(document.activeElement).toBe(link)
  expect(button.textContent).toBe('show less')
  expect(button.getAttribute('aria-expanded')).toBe('true')
  expect(region?.classList.contains('prose-fold')).toBe(false)
  expect(region?.scrollTop).toBe(0)
})

it('scrolls a link that expands a folded field into view once it has expanded', () => {
  layOutByParagraphs()
  const notes = `${longNotes}\nVerified at [the run log](https://example.com/run/42).`
  const field = section(render({ ...ticket, notes }), 'Notes')
  const button = foldButton(field)
  const link = field.querySelector<HTMLAnchorElement>('a[href="https://example.com/run/42"]')
  if (!button || !link) throw new Error('fold button or link not found')
  const region = document.getElementById(button.getAttribute('aria-controls') ?? '')
  const foldedWhenScrolled: boolean[] = []
  link.scrollIntoView = vi.fn(() => {
    foldedWhenScrolled.push(region?.classList.contains('prose-fold') ?? true)
  })

  act(() => link.focus())
  expect(link.scrollIntoView).toHaveBeenCalledTimes(1)
  expect(link.scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' })
  expect(foldedWhenScrolled).toEqual([false])
  expect(region?.scrollTop).toBe(0)
})

it('shows no fold button on a field shorter than the fold height', () => {
  layOutByParagraphs()
  const body = render(ticket)
  expect(foldButton(section(body, 'Description'))).toBeUndefined()
  expect(body.querySelector('[data-empty-fields]')?.textContent).toBe('+ design')
  expect(foldButton(section(body, 'Notes'))).toBeDefined()
})

it('shows no fold button for a field that measures zero high', () => {
  const body = render(ticket)
  expect(foldButton(section(body, 'Notes'))).toBeUndefined()
  expect(section(body, 'Notes').querySelector('.prose-fold')).toBeNull()
})

it('shows no fold button for notes that hold only reference definitions', () => {
  layOutByParagraphs()
  const notes = Array.from(
    { length: 13 },
    (_, i) => `[ref${i + 1}]: https://example.com/a/long/path/to/reference/number/${i + 1}`,
  ).join('\n')
  const field = section(render({ ...ticket, notes }), 'Notes')
  expect(field.querySelectorAll('.prose-loom > p')).toHaveLength(0)
  expect(foldButton(field)).toBeUndefined()
  expect(field.querySelector('.prose-fold')).toBeNull()
})

it('renders a description with a CRLF blank line as markdown always did', () => {
  const description = 'First\r\ncontinuation\r\n\r\nLast'
  const field = section(render({ ...ticket, description }), 'Description')
  expect([...field.querySelectorAll('.prose-loom > p')].map((p) => p.textContent)).toEqual([
    'First\ncontinuation',
    'Last',
  ])
})

it('folds each field on its own', () => {
  layOutByParagraphs()
  const body = render({ ...ticket, description: longNotes })
  const description = foldButton(section(body, 'Description'))
  act(() => description?.click())
  expect(description?.textContent).toBe('show less')
  expect(foldButton(section(body, 'Notes'))?.textContent).toBe('show all')
})

it('never folds the notes while they are being edited', () => {
  layOutByParagraphs()
  const notes = section(render(ticket), 'Notes')
  act(() => notes.querySelector<HTMLButtonElement>('button[aria-label="Edit notes"]')?.click())
  const editor = notes.querySelector('textarea')
  expect(editor?.value).toBe(longNotes)
  expect(foldButton(notes)).toBeUndefined()
  expect(notes.querySelector('.prose-fold')).toBeNull()
})

it('starts folded again when another ticket opens', () => {
  layOutByParagraphs()
  const button = foldButton(section(render(ticket), 'Notes'))
  act(() => button?.click())
  expect(button?.textContent).toBe('show less')

  const next = { ...ticket, id: 'loom-fold-2' }
  const notes = section(render(next), 'Notes')
  expect(foldButton(notes)?.textContent).toBe('show all')
})
