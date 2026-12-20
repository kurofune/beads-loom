import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { ApiError } from '@/api/client'
import { useReachableWriteBlock } from '@/api/hooks'
import { useAnswerHuman, type HumanAnswer } from '@/api/human'
import { isSubmitEnter } from '@/lib/enter'
import { useTextScale } from '@/lib/text-size'
import { Dialog } from './Dialog'
import { useInteractionLock } from './Live'
import { useToast } from './Toast'

function failureText(err: unknown): string {
  if (err instanceof ApiError) return err.stderr ?? err.message
  return err instanceof Error ? err.message : String(err)
}

type Open = 'reply' | 'dismiss' | null

/**
 * An Asked of you row for a bead that asks for a person, with the owner's two
 * answers: Reply opens a box under the row whose text goes to
 * `bd human respond`; Dismiss asks once, then runs `bd human dismiss`. Both
 * run in the bead's own project.
 *
 * Nothing moves until bd has answered. A write bd refuses shows bd's words in
 * the row and leaves the row and the typed reply in place; one it makes drops
 * the row from Now (useAnswerHuman). On a read-only or unreachable project
 * both controls say why they are off instead of acting.
 *
 * `onBusy` reports while the box or the confirmation is up, so the page can
 * hold its poll and keyboard walk under it.
 */
export function AnswerableRow({
  project,
  id,
  title,
  onBusy,
  children,
}: {
  project: string
  id: string
  title: string
  onBusy: (busy: boolean) => void
  children: ReactNode
}) {
  const answer = useAnswer({ project, id, title, onBusy })
  return (
    <div data-answerable={id}>
      <div className="flex items-center gap-1">
        <div className="min-w-0 flex-1">{children}</div>
        {answer.buttons}
      </div>
      {answer.below}
    </div>
  )
}

/** Which rows have a reply or a dismissal open, by key: `busy` while any
 *  does, so a page can hold its reads and keyboard walk under it. */
export function useAnswering(): { busy: boolean; mark: (key: string, busy: boolean) => void } {
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set())
  const mark = useCallback(
    (key: string, busy: boolean) =>
      setOpen((current) => {
        if (current.has(key) === busy) return current
        const next = new Set(current)
        if (busy) next.add(key)
        else next.delete(key)
        return next
      }),
    [],
  )
  return { busy: open.size > 0, mark }
}

/**
 * The owner's two answers to a bead that asks for a person, for a row to
 * place: `buttons` (Reply and Dismiss) on the row, and `below` (the reply
 * box, bd's refusal, the dismiss confirmation) under it. AnswerableRow lays
 * them out for Now; Work puts the buttons among the row's own controls.
 */
export function useAnswer({
  project,
  id,
  title,
  onBusy,
}: {
  project: string
  id: string
  title: string
  onBusy: (busy: boolean) => void
}): { buttons: ReactNode; below: ReactNode } {
  const block = useReachableWriteBlock(project)
  const answer = useAnswerHuman()
  const toast = useToast()
  const [open, setOpen] = useState<Open>(null)
  const [text, setText] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  useInteractionLock(open !== null)
  useEffect(() => {
    onBusy(open !== null)
  }, [open, onBusy])
  useEffect(() => () => onBusy(false), [onBusy])

  const send = async (what: HumanAnswer) => {
    if (block || pending) return
    setPending(true)
    setError(null)
    try {
      await answer.mutateAsync({ project, id, answer: what })
      toast.push({ tone: 'ok', title: what.kind === 'reply' ? `Replied to ${id}` : `Dismissed ${id}` })
      setOpen(null)
      setText('')
    } catch (err) {
      setError(failureText(err))
      if (what.kind === 'dismiss') setOpen(null)
    } finally {
      setPending(false)
    }
  }

  const closeDismiss = useCallback(() => {
    if (!pending) setOpen(null)
  }, [pending])

  return {
    buttons: (
      <>
        <AnswerButton
          label="Reply"
          id={id}
          block={block}
          title={`Reply to ${id}: bd human respond adds your reply as a comment and closes it`}
          pressed={open === 'reply'}
          onClick={() => {
            setError(null)
            setOpen(open === 'reply' ? null : 'reply')
          }}
        />
        <AnswerButton
          label="Dismiss"
          id={id}
          block={block}
          title={`Dismiss ${id}: bd human dismiss closes it without a reply`}
          onClick={() => {
            setError(null)
            setOpen('dismiss')
          }}
        />
      </>
    ),
    below: (
      <>
        {open === 'reply' && (
          <ReplyBox
            id={id}
            text={text}
            onText={setText}
            pending={pending}
            block={block}
            onSend={() => void send({ kind: 'reply', text })}
            onCancel={() => {
              setOpen(null)
              setError(null)
            }}
          />
        )}
        {error && (
          <div
            role="alert"
            className="mx-2 mt-1 mb-1.5 rounded-md border px-2.5 py-1.5 text-[11.5px]"
            style={{ borderColor: 'var(--danger)', background: 'color-mix(in oklab, var(--danger) 10%, transparent)' }}
            data-answer-error=""
          >
            <p className="font-semibold text-ink">Not sent; nothing changed on {id}</p>
            <p className="mt-0.5 whitespace-pre-wrap text-muted [overflow-wrap:anywhere]">{error}</p>
          </div>
        )}
        {open === 'dismiss' && (
          <Dialog
            title={`Dismiss ${id}?`}
            subtitle="bd human dismiss: the bead closes as Dismissed, with no reply."
            onClose={closeDismiss}
            footer={
              <>
                <button type="button" className="btn btn-quiet" data-secondary disabled={pending} onClick={closeDismiss}>
                  Cancel
                </button>
                <button
                  type="button"
                  className="btn"
                  data-dismiss-confirm=""
                  disabled={pending || Boolean(block)}
                  title={block ?? undefined}
                  style={
                    pending || block
                      ? { opacity: 0.5 }
                      : { background: 'var(--accent)', color: 'var(--accent-text)', boxShadow: 'none' }
                  }
                  onClick={() => void send({ kind: 'dismiss' })}
                >
                  {pending ? 'Dismissing…' : 'Dismiss'}
                </button>
              </>
            }
          >
            <div className="space-y-2 text-[12.5px] leading-relaxed text-muted">
              <p>
                <span className="mono text-ink">{id}</span> <span className="text-ink">{title}</span> asks for you.
              </p>
              <p>Dismissing it closes it for good without an answer, and it leaves Asked of you.</p>
            </div>
          </Dialog>
        )}
      </>
    ),
  }
}

function AnswerButton({
  label,
  id,
  block,
  title,
  pressed,
  onClick,
}: {
  label: string
  id: string
  block: string | null
  title: string
  pressed?: boolean
  onClick: () => void
}) {
  return (
    <button
      type="button"
      className="btn h-6 shrink-0 text-[11.5px]"
      aria-label={`${label} ${id}`}
      aria-disabled={block ? true : undefined}
      aria-expanded={pressed === undefined || block ? undefined : pressed}
      title={block ?? title}
      style={block ? { opacity: 0.5, cursor: 'not-allowed' } : undefined}
      onClick={block ? undefined : onClick}
      data-answer-action={label.toLowerCase()}
    >
      {label}
    </button>
  )
}

function ReplyBox({
  id,
  text,
  onText,
  pending,
  block,
  onSend,
  onCancel,
}: {
  id: string
  text: string
  onText: (text: string) => void
  pending: boolean
  block: string | null
  onSend: () => void
  onCancel: () => void
}) {
  const scale = useTextScale()
  const empty = text.trim() === ''
  const why = block ?? (empty ? 'Type a reply to send it' : null)
  return (
    <div className="mx-2 mt-1 mb-1.5" data-reply-box={id}>
      <textarea
        className="field w-full resize-none py-1.5 leading-[1.45]"
        style={{ height: 60 * scale }}
        value={text}
        placeholder={`Reply to ${id}…`}
        aria-label={`Reply to ${id}`}
        autoFocus
        readOnly={pending}
        onChange={(e) => onText(e.target.value)}
        onKeyDown={(e) => {
          if (isSubmitEnter(e) && (e.metaKey || e.ctrlKey)) {
            e.preventDefault()
            if (!why) onSend()
          }
        }}
      />
      <div className="mt-1 flex items-center gap-2">
        <button
          type="button"
          className="btn h-6 text-[11.5px]"
          disabled={pending || Boolean(why)}
          title={why ?? `Send through bd human respond; ${id} closes as Responded`}
          style={
            pending || why
              ? { opacity: 0.5 }
              : { background: 'var(--accent)', color: 'var(--accent-text)', boxShadow: 'none' }
          }
          onClick={onSend}
          data-reply-send=""
        >
          {pending ? 'Sending…' : 'Send'}
        </button>
        <button type="button" className="btn btn-quiet h-6 text-[11.5px]" disabled={pending} onClick={onCancel}>
          Cancel
        </button>
        <span className="ml-auto text-[10.5px] text-faint">
          Sends as a comment and closes {id} · <kbd className="kbd">⌘</kbd> <kbd className="kbd">↵</kbd>
        </span>
      </div>
    </div>
  )
}
