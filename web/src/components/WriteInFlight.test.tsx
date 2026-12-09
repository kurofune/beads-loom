import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Initiative } from '@/api/types'
import { NO_TARGET_LABEL } from '@/lib/target-nudge'
import { CloseDialog } from './CloseDialog'
import { EpicTargetPanel } from './EpicTargetNudge'
import { QuickCreate } from './QuickCreate'
import { ToastProvider } from './Toast'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

vi.mock('./Live', () => ({ useInteractionLock: () => undefined }))

const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

interface Sent {
  method: string
  url: string
  body: unknown
}

/**
 * Stubs fetch. Every write (any non-GET) is recorded and answered by the next
 * of `answers`; the last answer repeats. Reads get a 404 the dialogs ignore.
 */
function stubWrites(...answers: (() => Promise<Response>)[]) {
  const sent: Sent[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const method = init?.method ?? 'GET'
      if (method === 'GET') return reply(404, { error: 'not stubbed' })
      sent.push({ method, url: String(input), body: JSON.parse(String(init?.body)) })
      return answers[Math.min(sent.length, answers.length) - 1]!()
    }),
  )
  return sent
}

/** A reply the test releases when it chooses; until then the write is pending. */
function held(status: number, body: unknown) {
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  return { answer: () => gate.then(() => reply(status, body)), release }
}

const ok = (body: unknown) => () => Promise.resolve(reply(200, body))
const fails = () => Promise.resolve(reply(500, { error: 'bd: database is locked' }))

let root: Root | undefined

afterEach(() => {
  if (root) act(() => root?.unmount())
  root = undefined
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})

function mount(node: ReactNode) {
  const container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  act(() =>
    root?.render(
      <QueryClientProvider client={qc}>
        <ToastProvider>{node}</ToastProvider>
      </QueryClientProvider>,
    ),
  )
}

function button(label: string): HTMLButtonElement {
  const found = [...document.querySelectorAll<HTMLButtonElement>('button')].find(
    (b) => b.textContent?.trim() === label,
  )
  if (!found) throw new Error(`no button "${label}"; have: ${[...document.querySelectorAll('button')].map((b) => b.textContent).join(' | ')}`)
  return found
}

/**
 * Clicks without letting TanStack's notifier tick in between: each click is
 * its own act, the way two real clicks are two events, but no timer runs.
 */
function clickRepeatedly(label: string, times = 3) {
  const target = button(label)
  for (let i = 0; i < times; i++) act(() => target.click())
}

function enter(el: Element, init: KeyboardEventInit = {}) {
  act(() => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init }))
  })
}

function typeInto(el: HTMLInputElement, text: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  act(() => {
    setter.call(el, text)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

/** Lets fetch, the mutation and React settle. */
async function flush() {
  for (let i = 0; i < 5; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
}

const dialogInput = () => document.querySelector<HTMLInputElement>('[role="dialog"] input')!
const toastText = () => document.querySelector('[role="status"]')?.textContent ?? ''

describe('CloseDialog, single close', () => {
  const renderClose = () => {
    const onClose = vi.fn()
    mount(<CloseDialog project="loom" ids={['loom-7']} onClose={onClose} />)
    typeInto(dialogInput(), 'done')
    return onClose
  }

  it('sends one close for a triple click, shows Closing… while it is pending, and closes once', async () => {
    const pending = held(200, { id: 'loom-7', status: 'closed' })
    const sent = stubWrites(pending.answer)
    const onClose = renderClose()

    clickRepeatedly('Close issue')
    enter(dialogInput())
    await flush()

    expect(sent).toEqual([{ method: 'POST', url: '/api/projects/loom/issues/loom-7/close', body: { reason: 'done' } }])
    expect(button('Closing…').disabled).toBe(true)

    pending.release()
    await flush()
    expect(sent).toHaveLength(1)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('after a failed close stays open with the idle button enabled, and a retry sends again', async () => {
    const sent = stubWrites(fails, ok({ id: 'loom-7', status: 'closed' }))
    const onClose = renderClose()

    act(() => button('Close issue').click())
    await flush()

    expect(sent).toHaveLength(1)
    expect(onClose).not.toHaveBeenCalled()
    expect(toastText()).toContain('Could not close loom-7')
    expect(button('Close issue').disabled).toBe(false)

    act(() => button('Close issue').click())
    await flush()
    expect(sent).toHaveLength(2)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('sends one forced close for a triple click on Close anyway', async () => {
    const pending = held(200, { id: 'loom-7', status: 'closed' })
    const sent = stubWrites(
      () => Promise.resolve(reply(409, { error: 'claimed', stderr: '', assignee: 'alice' })),
      pending.answer,
    )
    const onClose = renderClose()
    act(() => button('Close issue').click())
    await flush()
    expect(document.querySelector('[role="dialog"]')!.textContent).toContain('alice')

    clickRepeatedly('Close anyway')
    await flush()

    expect(sent.map((s) => s.body)).toEqual([{ reason: 'done' }, { reason: 'done', force: true }])
    expect(button('Closing…').disabled).toBe(true)
    pending.release()
    await flush()
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

describe('CloseDialog, bulk close', () => {
  const renderBulk = () => {
    const onClose = vi.fn()
    mount(<CloseDialog project="loom" ids={['loom-7', 'loom-8']} onClose={onClose} />)
    typeInto(dialogInput(), 'obsolete')
    return onClose
  }

  it('sends one bulk close for a triple click and shows Closing… while it is pending', async () => {
    const pending = held(200, { updated: 2 })
    const sent = stubWrites(pending.answer)
    const onClose = renderBulk()

    clickRepeatedly('Close issue')
    enter(dialogInput())
    await flush()

    expect(sent).toEqual([
      { method: 'POST', url: '/api/projects/loom/issues/close', body: { ids: ['loom-7', 'loom-8'], reason: 'obsolete' } },
    ])
    expect(button('Closing…').disabled).toBe(true)

    pending.release()
    await flush()
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('after a failed bulk close stays open with the idle button enabled, and a retry sends again', async () => {
    const sent = stubWrites(fails, ok({ updated: 2 }))
    const onClose = renderBulk()

    act(() => button('Close issue').click())
    await flush()

    expect(sent).toHaveLength(1)
    expect(onClose).not.toHaveBeenCalled()
    expect(toastText()).toContain('Could not close the issues')
    expect(button('Close issue').disabled).toBe(false)

    act(() => button('Close issue').click())
    await flush()
    expect(sent).toHaveLength(2)
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

describe('QuickCreate', () => {
  const renderCreate = () => {
    const onCreated = vi.fn()
    mount(<QuickCreate project="loom" issues={[]} onClose={vi.fn()} onCreated={onCreated} />)
    typeInto(dialogInput(), 'Write the thing')
    return onCreated
  }

  it('sends one create for a triple click or a held ⌘↵ and shows Creating… while it is pending', async () => {
    const pending = held(200, { id: 'loom-new' })
    const sent = stubWrites(pending.answer)
    const onCreated = renderCreate()

    clickRepeatedly('Create issue')
    enter(dialogInput(), { metaKey: true })
    await flush()

    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ method: 'POST', url: '/api/projects/loom/issues', body: { title: 'Write the thing' } })
    expect(button('Creating…').disabled).toBe(true)

    pending.release()
    await flush()
    expect(onCreated).toHaveBeenCalledTimes(1)
    expect(onCreated).toHaveBeenCalledWith('loom-new')
  })

  it('after a failed create stays open with the idle button enabled, and a retry sends again', async () => {
    const sent = stubWrites(fails, ok({ id: 'loom-new' }))
    const onCreated = renderCreate()

    act(() => button('Create issue').click())
    await flush()

    expect(sent).toHaveLength(1)
    expect(onCreated).not.toHaveBeenCalled()
    expect(document.querySelector('[role="dialog"]')).not.toBeNull()
    expect(toastText()).toContain('Could not create the issue')
    expect(button('Create issue').disabled).toBe(false)

    act(() => button('Create issue').click())
    await flush()
    expect(sent).toHaveLength(2)
    expect(onCreated).toHaveBeenCalledTimes(1)
  })
})

describe('EpicTargetPanel', () => {
  const epic: Initiative = {
    id: 'epic-1',
    title: 'Title epic-1',
    status: 'open',
    priority: 2,
    assignee: '',
    due: null,
    updated: '2026-08-01T00:00:00Z',
    lastActivity: '2026-08-02T00:00:00Z',
    subtree: { total: 4, closed: 1, started: 2, ready: 1, depBlocked: 0, deferScheduled: 0, chained: 0 },
    closeEligible: false,
    needsTarget: true,
    health: { state: 'no-target', explanation: 'No due date — no target to assess' },
    noReceipt: { total: 0, noAcceptance: 0, noCloseReason: 0 },
  }

  const renderPanel = () => {
    const onClose = vi.fn()
    mount(<EpicTargetPanel project="loom" initiative={epic} onClose={onClose} onDismiss={vi.fn()} />)
    typeInto(document.querySelector<HTMLInputElement>('input[type="date"]')!, '2030-09-30')
    return onClose
  }

  const expectAllDisabled = () => {
    expect(button('Saving…').disabled).toBe(true)
    expect(button('Not time-boxed').disabled).toBe(true)
    expect(button('Dismiss').disabled).toBe(true)
  }

  it('sends one set-target write for a triple click, Enter or Not time-boxed while it is pending', async () => {
    const pending = held(200, { id: 'epic-1' })
    const sent = stubWrites(pending.answer)
    const onClose = renderPanel()

    clickRepeatedly('Set target')
    enter(document.querySelector('input[type="date"]')!)
    act(() => button('Not time-boxed').click())
    await flush()

    expect(sent).toEqual([{ method: 'PATCH', url: '/api/projects/loom/issues/epic-1', body: { due: '2030-09-30' } }])
    expectAllDisabled()

    pending.release()
    await flush()
    expect(sent).toHaveLength(1)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('sends one not-time-boxed write for a triple click and shows Saving… while it is pending', async () => {
    const pending = held(200, { id: 'epic-1' })
    const sent = stubWrites(pending.answer)
    const onClose = renderPanel()

    clickRepeatedly('Not time-boxed')
    act(() => button('Saving…').click())
    await flush()

    expect(sent).toEqual([
      { method: 'PATCH', url: '/api/projects/loom/issues/epic-1', body: { labelsAdd: [NO_TARGET_LABEL] } },
    ])
    expectAllDisabled()

    pending.release()
    await flush()
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['Set target', 'Could not set a due date on epic-1'],
    ['Not time-boxed', `Could not label epic-1 ${NO_TARGET_LABEL}`],
  ])('after a failed %s write stays open with every button enabled, and a retry sends again', async (label, error) => {
    const sent = stubWrites(fails, ok({ id: 'epic-1' }))
    const onClose = renderPanel()

    act(() => button(label).click())
    await flush()

    expect(sent).toHaveLength(1)
    expect(onClose).not.toHaveBeenCalled()
    expect(toastText()).toContain(error)
    expect(button('Set target').disabled).toBe(false)
    expect(button('Not time-boxed').disabled).toBe(false)
    expect(button('Dismiss').disabled).toBe(false)

    act(() => button(label).click())
    await flush()
    expect(sent).toHaveLength(2)
    expect(sent[1]!.body).toEqual(sent[0]!.body)
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
