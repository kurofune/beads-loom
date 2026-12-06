import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes, useNavigate, type NavigateFunction } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Memory, Project } from '@/api/types'
import { ToastProvider } from '@/components/Toast'
import { filterMemories, memoryTotal } from '@/lib/memories'
import { testProject } from '@/test/projects'
import { settle, until } from '@/test/render'
import { MEMORIES_INTRO, MemoriesView } from './MemoriesView'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const live = vi.hoisted(() => ({ interactionLock: vi.fn() }))

vi.mock('@/components/Live', () => ({
  useInteractionLock: (active: boolean) => live.interactionLock(active),
}))
vi.mock('@/components/DoltSync', () => ({ DoltSync: () => null }))

const MEMORIES: Memory[] = [
  { key: 'auth-jwt', content: 'The auth module uses JWT, not sessions.' },
  { key: 'dolt-phantoms', content: 'Dolt phantom databases hide in three places.' },
  { key: 'race-flag', content: 'Always run Go tests with -race.' },
]

interface Sent {
  method: string
  path: string
  body: unknown
}

type Reply = { status: number; body: unknown } | 'pending'

let root: Root | undefined

afterEach(() => {
  if (root) act(() => root?.unmount())
  root = undefined
  document.body.replaceChildren()
  live.interactionLock.mockClear()
  vi.unstubAllGlobals()
})

let navigate: NavigateFunction | undefined

function NavigateProbe() {
  navigate = useNavigate()
  return null
}

async function go(to: string) {
  await act(async () => {
    void navigate!(to)
  })
  await settle()
}

async function renderMemories({
  project = testProject('loom'),
  others = [],
  list = MEMORIES,
  onList,
  onWrite,
}: {
  project?: Project
  others?: Project[]
  list?: Memory[]
  onList?: () => Reply
  onWrite?: (sent: Sent) => Reply
} = {}) {
  const sent: Sent[] = []
  let store = [...list]
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://loom.test')
      const method = init?.method ?? 'GET'
      const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined
      const path = url.pathname
      const reply = (r: Reply) =>
        r === 'pending'
          ? new Promise<Response>(() => undefined)
          : new Response(JSON.stringify(r.body), { status: r.status, headers: { 'Content-Type': 'application/json' } })
      if (method === 'GET' && /^\/api\/projects\/[^/]+\/memories$/.test(path)) {
        return reply(onList?.() ?? { status: 200, body: store })
      }
      if (method === 'GET') return reply({ status: 404, body: { error: `no stub for ${path}` } })
      const entry = { method, path, body }
      sent.push(entry)
      const custom = onWrite?.(entry)
      if (custom) return reply(custom)
      const key = decodeURIComponent(path.split('/memories/')[1] ?? '')
      if (method === 'DELETE') {
        store = store.filter((m) => m.key !== key)
        return reply({ status: 200, body: { deleted: true, key } })
      }
      const { content, key: newKey } = body as { content: string; key?: string }
      const memory = { key: method === 'PUT' ? key : newKey || 'derived-key', content }
      store = [...store.filter((m) => m.key !== memory.key), memory]
      return reply({ status: method === 'POST' ? 201 : 200, body: memory })
    }),
  )

  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const projects = [project, ...others]
  qc.setQueryData(['projects'], projects)
  const container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () => {
    root!.render(
      <QueryClientProvider client={qc}>
        <ToastProvider>
          <MemoryRouter initialEntries={[`/${project.name}/memories`]}>
            <NavigateProbe />
            <Routes>
              <Route path="/:project/memories" element={<MemoriesView projects={projects} />} />
            </Routes>
          </MemoryRouter>
        </ToastProvider>
      </QueryClientProvider>,
    )
  })
  await settle()
  return { container, sent }
}

const rows = (container: HTMLElement) => [...container.querySelectorAll<HTMLElement>('[data-memory]')]
const keys = (container: HTMLElement) => rows(container).map((row) => row.dataset.memory)

function button(container: ParentNode, name: string): HTMLButtonElement {
  const found = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
    (b) => b.getAttribute('aria-label') === name || b.textContent?.trim() === name,
  )
  if (!found) throw new Error(`no button named ${name}`)
  return found
}

async function click(el: HTMLElement) {
  await act(async () => {
    el.click()
  })
  await settle()
}

async function type(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

async function press(key: string, target: EventTarget = window, init: KeyboardEventInit = {}) {
  await act(async () => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }))
  })
  await settle()
}

const filterBox = (container: HTMLElement) => {
  const input = container.querySelector<HTMLInputElement>('input[type="search"]')
  if (!input) throw new Error('no filter box')
  return input
}

const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')

describe('filterMemories', () => {
  it('matches the key and the content, ignoring case', () => {
    expect(filterMemories(MEMORIES, 'JWT').map((m) => m.key)).toEqual(['auth-jwt'])
    expect(filterMemories(MEMORIES, 'phantom').map((m) => m.key)).toEqual(['dolt-phantoms'])
    expect(filterMemories(MEMORIES, 'three places').map((m) => m.key)).toEqual(['dolt-phantoms'])
    expect(filterMemories(MEMORIES, 'race GO').map((m) => m.key)).toEqual(['race-flag'])
  })

  it('keeps every memory for a blank filter and none for a miss', () => {
    expect(filterMemories(MEMORIES, '  ')).toEqual(MEMORIES)
    expect(filterMemories(MEMORIES, 'nothing-like-this')).toEqual([])
  })

  it('says the total, and how many a filter shows', () => {
    expect(memoryTotal(3, 3)).toBe('3 memories')
    expect(memoryTotal(1, 1)).toBe('1 memory')
    expect(memoryTotal(1, 3)).toBe('1 of 3 memories')
  })
})

describe('MemoriesView', () => {
  it('lists every memory with its key, content, the total and what memories are', async () => {
    const { container } = await renderMemories()
    expect(keys(container)).toEqual(['auth-jwt', 'dolt-phantoms', 'race-flag'])
    const first = rows(container)[0]!
    expect(first.querySelector('.mono')?.textContent).toBe('auth-jwt')
    expect(first.textContent).toContain('The auth module uses JWT, not sessions.')
    expect(container.textContent).toContain(MEMORIES_INTRO)
    expect(container.querySelector('[data-total]')?.textContent).toBe('3 memories')
  })

  it('counts the memories on the Memories tab', async () => {
    const { container } = await renderMemories()
    const tab = [...container.querySelectorAll('[role="tab"]')].find((t) => t.textContent?.startsWith('Memories'))
    expect(tab?.getAttribute('aria-selected')).toBe('true')
    expect(tab?.querySelector('[data-count="memories"]')?.textContent).toBe('3')
  })

  it('filters by key and by content and says how many it shows', async () => {
    const { container } = await renderMemories()
    await type(filterBox(container), 'phantoms')
    expect(keys(container)).toEqual(['dolt-phantoms'])
    expect(container.querySelector('[data-total]')?.textContent).toBe('1 of 3 memories')

    await type(filterBox(container), 'sessions')
    expect(keys(container)).toEqual(['auth-jwt'])

    await type(filterBox(container), 'zzz')
    expect(keys(container)).toEqual([])
    expect(container.textContent).toContain('No memory matches the filter')
    await click(button(container, 'Clear filter'))
    expect(keys(container)).toHaveLength(3)
  })

  it('focuses the filter on / and clears it on Escape', async () => {
    const { container } = await renderMemories()
    await press('/')
    const input = filterBox(container)
    expect(document.activeElement).toBe(input)
    await type(input, 'jwt')
    await press('Escape', input)
    expect(input.value).toBe('')
  })

  it('deletes only after a confirmation that names the key', async () => {
    const { container, sent } = await renderMemories()
    await click(button(container, 'Delete memory dolt-phantoms'))

    const confirm = dialog()
    expect(confirm).not.toBeNull()
    expect(confirm!.querySelector('[data-confirm-key]')?.textContent).toBe('dolt-phantoms')
    expect(sent).toEqual([])

    await click(button(confirm!, 'Cancel'))
    expect(dialog()).toBeNull()
    expect(sent).toEqual([])
    expect(keys(container)).toContain('dolt-phantoms')

    await click(button(container, 'Delete memory dolt-phantoms'))
    await click(button(dialog()!, 'Delete dolt-phantoms'))
    expect(sent).toEqual([{ method: 'DELETE', path: '/api/projects/loom/memories/dolt-phantoms', body: undefined }])
    await until(() => !keys(container).includes('dolt-phantoms'))
    expect(keys(container)).toEqual(['auth-jwt', 'race-flag'])
    expect(dialog()).toBeNull()
  })

  it('drops an open confirmation and edit when the view moves to another project', async () => {
    const { container, sent } = await renderMemories({ others: [testProject('other')] })
    await click(button(container, 'Delete memory dolt-phantoms'))
    expect(dialog()).not.toBeNull()

    await go('/other/memories')
    await until(() => keys(container).length > 0)
    expect(dialog()).toBeNull()

    await click(button(container, 'Edit memory race-flag'))
    await type(container.querySelector('textarea')!, 'a draft for other')
    await act(async () => {
      void navigate!(-1)
    })
    await settle()
    await until(() => keys(container).length > 0)
    expect(container.querySelector('textarea')).toBeNull()
    expect(dialog()).toBeNull()

    await click(button(container, 'Delete memory dolt-phantoms'))
    await click(button(dialog()!, 'Delete dolt-phantoms'))
    expect(sent).toEqual([{ method: 'DELETE', path: '/api/projects/loom/memories/dolt-phantoms', body: undefined }])
  })

  it('holds the editor and every other write still while a save is pending', async () => {
    let finish: ((r: Response) => void) | undefined
    const { container, sent } = await renderMemories()
    const fetchMock = vi.mocked(globalThis.fetch)
    const passThrough = fetchMock.getMockImplementation()!
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) =>
      init?.method === 'PUT'
        ? new Promise<Response>((resolve) => {
            finish = resolve
          })
        : passThrough(input, init),
    )

    await click(button(container, 'Edit memory race-flag'))
    const row = () => rows(container).find((r) => r.dataset.memory === 'race-flag')!
    await type(row().querySelector('textarea')!, 'first save')
    await click(button(row(), 'Save memory race-flag'))
    expect(finish).toBeDefined()

    expect(row().querySelector('textarea')!.readOnly).toBe(true)
    expect(button(row(), 'Cancel').disabled).toBe(true)
    await press('Escape', row().querySelector('textarea')!)
    expect(row().querySelector('textarea')).not.toBeNull()
    expect(button(container, 'Edit memory auth-jwt').disabled).toBe(true)
    expect(button(container, 'Delete memory auth-jwt').disabled).toBe(true)
    expect(button(container, 'New memory').disabled).toBe(true)
    await press('c')
    expect(dialog()).toBeNull()

    await act(async () => {
      finish!(
        new Response(JSON.stringify({ key: 'race-flag', content: 'first save' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
    })
    await settle()
    await until(() => !container.querySelector('textarea'))
    expect(button(container, 'Edit memory auth-jwt').disabled).toBe(false)
    expect(sent).toEqual([])
  })

  it('opens the delete confirmation with Cancel focused, so Enter does not delete', async () => {
    const { container } = await renderMemories()
    await click(button(container, 'Delete memory auth-jwt'))
    expect(document.activeElement?.textContent).toBe('Cancel')
  })

  it('keeps the confirmation open and says why when bd refuses the delete', async () => {
    const { container } = await renderMemories({
      onWrite: () => ({ status: 422, body: { error: 'bd forget failed', stderr: 'database is locked' } }),
    })
    await click(button(container, 'Delete memory auth-jwt'))
    await click(button(dialog()!, 'Delete auth-jwt'))
    expect(dialog()?.querySelector('[role="alert"]')?.textContent).toContain('database is locked')
    expect(keys(container)).toContain('auth-jwt')
  })

  it('edits the content only and saves it with PUT', async () => {
    const { container, sent } = await renderMemories()
    await click(button(container, 'Edit memory race-flag'))

    const row = rows(container).find((r) => r.dataset.memory === 'race-flag')!
    const textarea = row.querySelector('textarea')!
    expect(textarea.value).toBe('Always run Go tests with -race.')
    expect(document.activeElement).toBe(textarea)
    expect(row.querySelector('input')).toBeNull()

    await type(textarea, 'Always run Go tests with -race -count=1.')
    await click(button(row, 'Save memory race-flag'))
    expect(sent).toEqual([
      {
        method: 'PUT',
        path: '/api/projects/loom/memories/race-flag',
        body: { content: 'Always run Go tests with -race -count=1.' },
      },
    ])
    await until(() => !rows(container).some((r) => r.querySelector('textarea')))
    expect(rows(container).find((r) => r.dataset.memory === 'race-flag')?.textContent).toContain('-count=1')
  })

  it('keeps an unsaved edit when the owner opens another memory to edit', async () => {
    const { container, sent } = await renderMemories()
    const row = (key: string) => rows(container).find((r) => r.dataset.memory === key)!

    await click(button(container, 'Edit memory auth-jwt'))
    await type(row('auth-jwt').querySelector('textarea')!, 'a draft for auth')
    await click(button(container, 'Edit memory race-flag'))

    expect(row('auth-jwt').querySelector('textarea')?.value).toBe('a draft for auth')
    expect(row('race-flag').querySelector('textarea')?.value).toBe('Always run Go tests with -race.')
    expect(document.activeElement).toBe(row('race-flag').querySelector('textarea'))

    await type(row('race-flag').querySelector('textarea')!, 'a draft for race')
    await click(button(row('race-flag'), 'Save memory race-flag'))
    await until(() => !row('race-flag').querySelector('textarea'))
    expect(row('auth-jwt').querySelector('textarea')?.value).toBe('a draft for auth')

    await type(filterBox(container), 'race')
    expect(keys(container)).toEqual(['race-flag'])
    await type(filterBox(container), '')
    expect(row('auth-jwt').querySelector('textarea')?.value).toBe('a draft for auth')

    await press('Escape', row('auth-jwt').querySelector('textarea')!)
    expect(container.querySelector('textarea')).toBeNull()
    expect(sent).toEqual([
      { method: 'PUT', path: '/api/projects/loom/memories/race-flag', body: { content: 'a draft for race' } },
    ])
  })

  it('cancels an edit with Escape and sends nothing', async () => {
    const { container, sent } = await renderMemories()
    await click(button(container, 'Edit memory auth-jwt'))
    const textarea = container.querySelector('textarea')!
    await type(textarea, 'changed')
    await press('Escape', textarea)
    expect(container.querySelector('textarea')).toBeNull()
    expect(sent).toEqual([])
  })

  it('refuses to save an empty memory', async () => {
    const { container, sent } = await renderMemories()
    await click(button(container, 'Edit memory auth-jwt'))
    await type(container.querySelector('textarea')!, '   ')
    expect(button(container, 'Save memory auth-jwt').disabled).toBe(true)
    expect(container.textContent).toContain('A memory cannot be empty')
    expect(sent).toEqual([])
  })

  it('escapes a key that holds a slash', async () => {
    const { container, sent } = await renderMemories({ list: [{ key: 'a/b', content: 'slashed' }] })
    await click(button(container, 'Edit memory a/b'))
    await type(container.querySelector('textarea')!, 'still slashed')
    await click(button(container, 'Save memory a/b'))
    expect(sent[0]?.path).toBe('/api/projects/loom/memories/a%2Fb')
  })

  it('creates a memory with content and a key, opened from the c key', async () => {
    const { container, sent } = await renderMemories()
    await press('c')
    const box = dialog()!
    expect(box.getAttribute('aria-label')).toBe('New memory')
    expect(button(box, 'Add memory').disabled).toBe(true)

    await type(box.querySelector<HTMLTextAreaElement>('textarea[aria-label="Memory content"]')!, 'Use make check before pushing.')
    await type(box.querySelector<HTMLInputElement>('input[aria-label="Memory key"]')!, 'make-check')
    await click(button(box, 'Add memory'))
    expect(sent).toEqual([
      { method: 'POST', path: '/api/projects/loom/memories', body: { content: 'Use make check before pushing.', key: 'make-check' } },
    ])
    await until(() => keys(container).includes('make-check'))
    expect(dialog()).toBeNull()
  })

  it('holds the new memory’s content and key read-only while it is being added', async () => {
    let finish: ((r: Response) => void) | undefined
    const { container, sent } = await renderMemories({
      onWrite: () => 'pending',
    })
    const fetchMock = vi.mocked(globalThis.fetch)
    const passThrough = fetchMock.getMockImplementation()!
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method !== 'POST') return passThrough(input, init)
      void passThrough(input, init)
      return new Promise<Response>((resolve) => {
        finish = resolve
      })
    })

    await click(button(container, 'New memory'))
    const content = () => dialog()!.querySelector<HTMLTextAreaElement>('textarea[aria-label="Memory content"]')!
    const key = () => dialog()!.querySelector<HTMLInputElement>('input[aria-label="Memory key"]')!
    await type(content(), 'Initial text')
    await type(key(), 'initial-key')
    expect(content().readOnly).toBe(false)
    expect(key().readOnly).toBe(false)

    await click(button(dialog()!, 'Add memory'))
    expect(finish).toBeDefined()
    expect(content().readOnly).toBe(true)
    expect(key().readOnly).toBe(true)
    expect(button(dialog()!, 'Cancel').disabled).toBe(true)

    await act(async () => {
      finish!(
        new Response(JSON.stringify({ key: 'initial-key', content: 'Initial text' }), {
          status: 201,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
    })
    await settle()
    await until(() => dialog() === null)
    expect(sent).toEqual([
      { method: 'POST', path: '/api/projects/loom/memories', body: { content: 'Initial text', key: 'initial-key' } },
    ])
  })

  it('keeps the new memory editable again when bd refuses it', async () => {
    const { container } = await renderMemories({
      onWrite: () => ({ status: 400, body: { error: 'bd refused the key' } }),
    })
    await click(button(container, 'New memory'))
    await type(dialog()!.querySelector('textarea')!, 'note')
    await click(button(dialog()!, 'Add memory'))
    expect(dialog()?.querySelector('[role="alert"]')).not.toBeNull()
    expect(dialog()!.querySelector('textarea')!.readOnly).toBe(false)
    expect(dialog()!.querySelector<HTMLInputElement>('input[aria-label="Memory key"]')!.readOnly).toBe(false)
  })

  it('keeps focus in the field being typed in', async () => {
    const { container } = await renderMemories()
    await click(button(container, 'New memory'))
    const keyInput = dialog()!.querySelector<HTMLInputElement>('input[aria-label="Memory key"]')!
    act(() => keyInput.focus())
    await type(keyInput, 's')
    await type(keyInput, 'sc')
    expect(document.activeElement).toBe(keyInput)
  })

  it('creates a memory without a key and lets bd name it', async () => {
    const { container, sent } = await renderMemories()
    await click(button(container, 'New memory'))
    await type(dialog()!.querySelector('textarea')!, 'A note with no key.')
    await click(button(dialog()!, 'Add memory'))
    expect(sent).toEqual([{ method: 'POST', path: '/api/projects/loom/memories', body: { content: 'A note with no key.' } }])
    await until(() => keys(container).includes('derived-key'))
  })

  it('shows why a new memory was refused and keeps the dialog', async () => {
    const { container } = await renderMemories({
      onWrite: () => ({ status: 409, body: { error: 'a memory named "auth-jwt" already exists; edit it instead' } }),
    })
    await click(button(container, 'New memory'))
    await type(dialog()!.querySelector('textarea')!, 'dup')
    await type(dialog()!.querySelector('input')!, 'auth-jwt')
    await click(button(dialog()!, 'Add memory'))
    expect(dialog()?.querySelector('[role="alert"]')?.textContent).toContain('already exists')
  })

  it('locks live refetches while an editor or dialog is open', async () => {
    const { container } = await renderMemories()
    live.interactionLock.mockClear()
    await click(button(container, 'Edit memory auth-jwt'))
    expect(live.interactionLock).toHaveBeenLastCalledWith(true)
  })

  it('says there are none yet when the store holds no memories', async () => {
    const { container } = await renderMemories({ list: [] })
    expect(container.textContent).toContain('No memories yet')
    expect(container.textContent).toContain('bd remember')
  })

  it('shows a skeleton while the list loads', async () => {
    const { container } = await renderMemories({ onList: () => 'pending' })
    expect(container.querySelector('[aria-busy="true"][aria-label="Loading memories"]')).not.toBeNull()
  })

  it('lays the memories out as top-aligned cards, one to three columns by the content’s width', async () => {
    const { container } = await renderMemories()
    expect(container.innerHTML).not.toContain('920px')
    expect(container.querySelector('.mx-auto')).toBeNull()

    const list = container.querySelector<HTMLElement>('ul[aria-label="Memories"]')!
    const classes = list.className.split(/\s+/)
    expect(classes).toEqual(expect.arrayContaining(['grid', 'items-start']))
    expect(classes).toEqual(
      expect.arrayContaining(['grid-cols-1', '@min-[1100px]:grid-cols-2', '@min-[1800px]:grid-cols-3']),
    )
    expect(list.className).not.toMatch(/\d+ch/)

    const content = list.closest('.\\@container')!
    expect(content).not.toBeNull()
    expect(content.contains(filterBox(container))).toBe(true)
    expect(content.contains(container.querySelector('[data-total]'))).toBe(true)
    expect(content.textContent).toContain(MEMORIES_INTRO)
  })

  it('reads and tabs through the cards in key order, each with its own edit and delete', async () => {
    const { container } = await renderMemories()
    expect(keys(container)).toEqual(['auth-jwt', 'dolt-phantoms', 'race-flag'])
    expect(container.querySelector('[tabindex]:not([tabindex="0"]):not([tabindex="-1"])')).toBeNull()
    const editButtons = [...container.querySelectorAll<HTMLButtonElement>('button[aria-label^="Edit memory"]')]
    expect(editButtons.map((b) => b.closest<HTMLElement>('[data-memory]')?.dataset.memory)).toEqual(keys(container))
    for (const card of rows(container)) {
      expect(card.tagName).toBe('LI')
      expect(button(card, `Delete memory ${card.dataset.memory}`)).toBeTruthy()
    }
  })

  it('caps each card’s prose at a reading width and breaks an unbroken token inside the card', async () => {
    const { container } = await renderMemories()
    for (const card of rows(container)) {
      const prose = card.querySelector<HTMLElement>('[data-memory-prose]')!
      const classes = prose.className.split(/\s+/)
      expect(classes.find((c) => c.startsWith('max-w-'))).toMatch(/^max-w-\[\d+ch\]$/)
      expect(classes).toContain('[overflow-wrap:anywhere]')
      expect(card.className.split(/\s+/)).toContain('min-w-0')
    }
  })

  it('opens the editor inside its card, at the card’s full width', async () => {
    const { container } = await renderMemories()
    await click(button(container, 'Edit memory dolt-phantoms'))
    const card = rows(container).find((r) => r.dataset.memory === 'dolt-phantoms')!
    const textarea = card.querySelector('textarea')!
    expect(textarea.className.split(/\s+/)).toEqual(expect.arrayContaining(['w-full', '[overflow-wrap:anywhere]']))
    expect(textarea.style.paddingInlineEnd).toMatch(/\d+ch/)
    expect(button(card, 'Save memory dolt-phantoms')).toBeTruthy()
    expect(card.parentElement?.className.split(/\s+/)).toContain('items-start')
  })

  it('lays the loading skeleton out in the same grid as the cards', async () => {
    const loading = await renderMemories({ onList: () => 'pending' })
    const skeleton = loading.container.querySelector<HTMLElement>('[aria-busy="true"]')!
    const skeletonGrid = [...skeleton.querySelectorAll<HTMLElement>('div')].find((d) => d.className.includes('@min-[1100px]:'))
    expect(skeleton.innerHTML).not.toContain('920px')
    act(() => root?.unmount())
    root = undefined
    document.body.replaceChildren()

    const { container } = await renderMemories()
    expect(skeletonGrid?.className).toBe(container.querySelector('ul[aria-label="Memories"]')?.className)
  })

  it('shows bd’s error with a retry when the read fails', { timeout: 10_000 }, async () => {
    let fail = true
    const { container } = await renderMemories({
      onList: () =>
        fail ? { status: 500, body: { error: 'bd kv read failed', stderr: 'Error: no beads database found' } } : { status: 200, body: MEMORIES },
    })
    for (let i = 0; i < 80 && !container.textContent?.includes('HTTP 500'); i++) await settle(50)
    expect(container.textContent).toContain('HTTP 500')
    expect(container.textContent).toContain('no beads database found')
    fail = false
    await click(button(container, 'Retry'))
    await until(() => rows(container).length === 3)
    expect(rows(container)).toHaveLength(3)
  })

  it('shows the unreachable state and asks bd nothing for a project whose server is down', async () => {
    const project = { ...testProject('loom'), reachable: false, reason: 'dial tcp: connection refused' }
    const { container } = await renderMemories({ project })
    expect(container.textContent).toContain('server unreachable')
    const calls = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls
    expect(calls.some(([input]) => String(input).includes('/memories'))).toBe(false)
  })

  it('disables every write on a read-only project and says why', async () => {
    const project = { ...testProject('loom'), writable: false, writeReason: 'bd writes to another database' }
    const { container } = await renderMemories({ project })
    expect(keys(container)).toHaveLength(3)
    expect(button(container, 'Edit memory auth-jwt').disabled).toBe(true)
    expect(button(container, 'Delete memory auth-jwt').disabled).toBe(true)
    const create = button(container, 'New memory')
    expect(create.disabled).toBe(true)
    expect(create.title).toBe('bd writes to another database')
    await press('c')
    expect(dialog()).toBeNull()
  })
})
