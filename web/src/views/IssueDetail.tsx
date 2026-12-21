import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import clsx from 'clsx'
import type { IssueDetail as Detail, IssueEvent, IssueRef } from '@/api/types'
import { BUILTIN_SCHEMA } from '@/api/types'
import { useIssue } from '@/api/hooks'
import { usePatchIssue, useReopenIssue } from '@/api/mutations'
import { FoldedProse } from '@/components/FoldedProse'
import { CloseGlyph } from '@/components/CheatSheet'
import { CommentComposer } from '@/components/CommentComposer'
import { CriteriaEditor } from '@/components/CriteriaEditor'
import { Section } from '@/components/DetailSection'
import { useLabelRules } from '@/components/labels'
import { useIntegrations } from '@/integrations'
import { InitiativeHealth } from '@/components/InitiativeHealth'
import { IssueCommits } from '@/components/IssueCommits'
import { TicketSummary } from '@/components/TicketSummary'
import { CopyForAgentButton } from '@/components/CopyForAgent'
import { CloseDialog } from '@/components/CloseDialog'
import { ReleaseDialog } from '@/components/ReleaseDialog'
import { EditMenu } from '@/components/EditMenu'
import { useToast } from '@/components/Toast'
import { useInteractionLock } from '@/components/Live'
import { rememberIssue } from '@/lib/recent'
import type { MenuKind, MenuRequest } from '@/components/Menu'
import { DetailSkeleton, ErrorState } from '@/components/states'
import { TypeGlyph, typeColor } from '@/components/TypeGlyph'
import {
  Assignee,
  ChildProgress,
  DeferredChip,
  LabelChip,
  PriorityBadge,
  StatusChip,
  StatusDot,
} from '@/components/primitives'
import {
  describeEvent,
  formatEstimate,
  notReadyReason,
  sortLabels,
  splitCriteria,
  statusLabel,
} from '@/lib/beads'
import { absoluteTime, dateOnly, relativeTime } from '@/lib/time'
import { openBlockerCount } from '@/lib/summary'
import {
  CHILD_GROUP_LABEL,
  CHILD_GROUPS,
  CLOSED_CHILDREN_SHOWN,
  groupChildren,
  openBlockers,
  PROSE_FOLD_LINES,
  SHEET_ORDER,
  sheetShape,
  type SheetSection,
} from '@/lib/sheetOrder'
import { isSubmitEnter } from '@/lib/enter'
import { isStaleClaim } from '@/lib/stale'

type ProseField = 'description' | 'acceptance' | 'design' | 'notes'
type FoldableField = Exclude<ProseField, 'description'>

const FOLDABLE_FIELDS: FoldableField[] = ['acceptance', 'design', 'notes']

const PROSE_LEGEND: Record<ProseField, string> = {
  description: 'Description',
  acceptance: 'Acceptance',
  design: 'Design',
  notes: 'Notes',
}

/**
 * The issue sheet.
 *
 * Laid out as a datasheet, not a card stack: a fixed 92px left gutter of
 * uppercase legends against a single content column. Every section — prose
 * field, dependency bucket — hangs off the same gutter, so the eye has
 * one rail to travel down instead of hunting card headers. The fields sit
 * above the rail as the chips that edit them, in two rows at most. Below them
 * the sections run in the order the bead's shape calls for (SHEET_ORDER).
 */
export function IssueDetail({
  project,
  id,
  onClose,
  onNavigate,
  step,
}: {
  project: string
  id: string
  onClose: () => void
  onNavigate: (id: string) => void
  /** The sheet's place in the Shipped list it was opened from, if it was. */
  step?: SheetStep | undefined
}) {
  const { data, dataUpdatedAt, isLoading, error, refetch } = useIssue(project, id)
  const panelRef = useRef<HTMLElement>(null)

  // Move focus into the sheet so screen readers and Tab both follow it.
  // Esc is bound in BacklogView, which owns both routes.
  useEffect(() => {
    panelRef.current?.focus()
  }, [id])

  // Record the visit with the title, not just the id: the palette no longer
  // holds a corpus it could look the title up in (loom-nlm), and the title is
  // right here on screen. Runs again when the detail resolves, so an entry
  // written before the fetch lands is filled in rather than left bare. The
  // status and priority ride along so the palette's Recent row can show them.
  useEffect(() => {
    rememberIssue(project, id, data?.title ?? '', { status: data?.status, priority: data?.priority })
  }, [data?.title, data?.status, data?.priority, id, project])

  return (
    <>
      <div
        className="scrim-in fixed inset-0"
        style={{ background: 'var(--scrim)', zIndex: 'var(--z-scrim)' }}
        onClick={onClose}
        role="presentation"
      />
      <aside
        ref={panelRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={data ? `${data.id} ${data.title}` : 'Issue'}
        data-issue-sheet=""
        className="panel-in fixed top-0 right-0 bottom-0 flex flex-col bg-raised outline-none"
        style={{
          width: 'min(var(--detail-w), 100vw)',
          zIndex: 'var(--z-panel)',
          boxShadow: 'var(--shadow-panel)',
        }}
      >
        {isLoading && step && <SheetHeader id={id} onClose={onClose} step={step} />}
        {isLoading && <DetailSkeleton />}
        {error && (
          <div className="flex h-full flex-col">
            <SheetHeader id={id} onClose={onClose} step={step} />
            <div className="flex-1">
              <ErrorState error={error} onRetry={refetch} />
            </div>
          </div>
        )}
        {data && (
          <SheetBody
            key={data.id}
            project={project}
            issue={data}
            fetchedAt={dataUpdatedAt}
            onClose={onClose}
            onNavigate={onNavigate}
            step={step}
          />
        )}
      </aside>
    </>
  )
}

/** Where a sheet opened from a list sits in it; a null step is an end. */
export interface SheetStep {
  at: number
  total: number
  /** The list's name; Shipped when absent. */
  list?: string
  onPrev: (() => void) | null
  onNext: (() => void) | null
}

function SheetHeader({
  id,
  type,
  onClose,
  step,
  children,
}: {
  id: string
  type?: string
  onClose: () => void
  step?: SheetStep | undefined
  children?: ReactNode
}) {
  return (
    <header className="@container flex shrink-0 items-center gap-2 border-b border-line px-5" style={{ height: 'var(--header-h)' }}>
      {type && (
        <span className="shrink-0 text-faint" title={type}>
          <TypeGlyph type={type} />
        </span>
      )}
      <span className="mono min-w-0 truncate text-[11.5px] text-muted" title={id}>
        {id}
      </span>
      <CopyIdButton id={id} />
      {type && (
        <span className="hidden shrink-0 text-[11px] font-medium @sm:inline" style={{ color: typeColor(type) }}>
          {type}
        </span>
      )}
      <div className="ml-auto flex shrink-0 items-center gap-2">
        {children}
        {step && <ShippedStepper step={step} />}
        <button
          type="button"
          className="icon-btn"
          onClick={onClose}
          aria-label="Close issue"
          title="Close (esc)"
        >
          <CloseGlyph />
        </button>
      </div>
    </header>
  )
}

function ShippedStepper({ step }: { step: SheetStep }) {
  const list = step.list ?? 'Shipped'
  const shipped = list === 'Shipped'
  return (
    <span className="flex shrink-0 items-center gap-0.5" data-shipped-step="" data-step-list={list}>
      <span className="mono mr-1 text-[11px] whitespace-nowrap text-faint" title={`Place in the ${list} list`}>
        {step.at} of {step.total}
      </span>
      <button
        type="button"
        className="icon-btn disabled:cursor-default disabled:opacity-40"
        aria-label={shipped ? 'Previous shipped bead' : `Previous bead in ${list}`}
        title={shipped ? 'Previous shipped (k)' : `Previous in ${list} (k)`}
        disabled={!step.onPrev}
        onClick={step.onPrev ?? undefined}
      >
        <ChevronGlyph flip />
      </button>
      <button
        type="button"
        className="icon-btn disabled:cursor-default disabled:opacity-40"
        aria-label={shipped ? 'Next shipped bead' : `Next bead in ${list}`}
        title={shipped ? 'Next shipped (j)' : `Next in ${list} (j)`}
        disabled={!step.onNext}
        onClick={step.onNext ?? undefined}
      >
        <ChevronGlyph />
      </button>
    </span>
  )
}

function ChevronGlyph({ flip = false }: { flip?: boolean }) {
  return (
    <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
      <path
        d={flip ? 'M7.5 3L4.5 6l3 3' : 'M4.5 3l3 3-3 3'}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function CopyIdButton({ id }: { id: string }) {
  const toast = useToast()
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), 1400)
    return () => window.clearTimeout(timer)
  }, [copied])
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(id)
      setCopied(true)
    } catch (error) {
      toast.error(`Could not copy ${id}`, error)
    }
  }
  return (
    <button
      type="button"
      className="chip shrink-0"
      data-tone="neutral"
      data-outline="true"
      aria-label={`Copy id ${id}`}
      title="Copy id"
      onClick={() => void copy()}
    >
      {copied ? 'copied' : 'copy'}
    </button>
  )
}

function SheetBody({
  project,
  issue,
  fetchedAt,
  onClose,
  onNavigate,
  step,
}: {
  project: string
  issue: Detail
  fetchedAt: number
  onClose: () => void
  onNavigate: (id: string) => void
  step: SheetStep | undefined
}) {
  const mounted = useIntegrations(project)
  const labelRules = useLabelRules()
  const criteria = splitCriteria(issue.acceptanceCriteria)
  const { deps } = issue
  const estimate = formatEstimate(issue.estimate)
  const toast = useToast()
  const reopen = useReopenIssue(project)
  const patchIssue = usePatchIssue(project)
  const [menu, setMenu] = useState<MenuRequest | null>(null)
  const [closing, setClosing] = useState(false)
  const [releasing, setReleasing] = useState(false)
  const now = Math.max(Date.now(), fetchedAt)
  const staleClaim = isStaleClaim(issue, BUILTIN_SCHEMA, now)
  const [editing, setEditing] = useState<ProseField | null>(null)
  const [draft, setDraft] = useState('')
  const [criteriaDraft, setCriteriaDraft] = useState<string[]>([''])
  const [confirmClear, setConfirmClear] = useState<ProseField | null>(null)
  const [titleDraft, setTitleDraft] = useState<string | null>(null)

  const saveTitle = () => {
    if (titleDraft === null) return
    const title = titleDraft.trim()
    if (title === '') return
    setTitleDraft(null)
    if (title === issue.title) return
    patchIssue.mutate(
      { id: issue.id, patch: { title } },
      {
        onSuccess: () => toast.push({ tone: 'ok', title: `Updated title of ${issue.id}` }),
        onError: (err) => {
          toast.error(`Could not update title of ${issue.id}`, err)
          setTitleDraft(titleDraft)
        },
      },
    )
  }

  const openEditor = (field: ProseField) => {
    setConfirmClear(null)
    if (field === 'acceptance') {
      const rows = issue.acceptanceCriteria.split('\n').filter((line) => line.trim().length > 0)
      setCriteriaDraft(rows.length > 0 ? rows : [''])
    } else {
      setDraft(issue[field])
    }
    setEditing(field)
  }

  const cancelEditor = () => {
    setConfirmClear(null)
    setEditing(null)
  }

  const commitEditor = (field: ProseField, value: string, failedCriteria?: string[]) => {
    const patch =
      field === 'description'
        ? { description: value }
        : field === 'acceptance'
          ? { acceptance: value }
          : field === 'design'
            ? { design: value }
            : { notes: value }
    patchIssue.mutate(
      { id: issue.id, patch },
      {
        onSuccess: () => toast.push({ tone: 'ok', title: `Updated ${field} of ${issue.id}` }),
        onError: (err) => {
          toast.error(`Could not update ${field} of ${issue.id}`, err)
          if (field === 'acceptance') {
            setCriteriaDraft(failedCriteria ?? (value ? value.split('\n') : ['']))
          } else {
            setDraft(value)
          }
          setEditing(field)
        },
      },
    )
    setConfirmClear(null)
    setEditing(null)
  }

  const saveEditor = (field: Exclude<ProseField, 'acceptance'>) => {
    if (draft.trim() === '') {
      if (issue[field] !== '') setConfirmClear(field)
      else setEditing(null)
      return
    }
    commitEditor(field, draft)
  }

  const saveAcceptance = () => {
    const acceptance = criteriaDraft.map((row) => row.trim()).filter(Boolean).join('\n')
    if (acceptance === '') {
      if (issue.acceptanceCriteria !== '') setConfirmClear('acceptance')
      else setEditing(null)
      return
    }
    commitEditor('acceptance', acceptance, criteriaDraft)
  }

  const isEmpty = (field: FoldableField) =>
    field === 'acceptance' ? criteria.length === 0 : issue[field].trim() === ''
  const shown = (field: FoldableField) => editing === field || !isEmpty(field)
  const folded = FOLDABLE_FIELDS.filter((field) => !shown(field))

  // Same guard as the list views: nothing refetches under an open popover.
  useInteractionLock(Boolean(menu) || closing || releasing || editing !== null || titleDraft !== null)

  /** Every metadata chip in this sheet is also a button; the popovers are the
   *  same ones the backlog rows and board cards open. */
  const openMenu = (kind: MenuKind) => (e: React.MouseEvent<HTMLElement>) =>
    setMenu({ kind, anchor: e.currentTarget.getBoundingClientRect(), ids: [issue.id] })

  const shape = sheetShape(issue)
  const waitingOn = openBlockers(deps.blockedBy)
  const resolvedBlockers = deps.blockedBy.filter((ref) => ref.status === 'closed')
  const followUps = deps.followUps ?? []

  const proseSection = (field: Exclude<ProseField, 'acceptance'>, lines?: number) => (
    <Section legend={PROSE_LEGEND[field]}>
      {editing === field ? (
        <ProseTextEditor
          field={field}
          value={draft}
          onChange={setDraft}
          onSave={() => saveEditor(field)}
          onCancel={cancelEditor}
          confirmClear={confirmClear === field}
          onKeepEditing={() => setConfirmClear(null)}
          onClear={() => commitEditor(field, '')}
        />
      ) : (
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <FoldedProse value={issue[field]} lines={lines} />
          </div>
          <ProseEditButton field={field} onEdit={openEditor} />
        </div>
      )}
    </Section>
  )

  const sections: Record<SheetSection, ReactNode> = {
    health: issue.due && issue.health && (
      <Section legend="Health">
        <HealthReading health={issue.health} />
      </Section>
    ),

    waitingOn: waitingOn.length > 0 && <WaitingOn refs={waitingOn} onNavigate={onNavigate} />,

    outcome: <Outcome issue={issue} />,

    progress: <ChildrenProgress issue={issue} />,

    children: deps.children.length > 0 && (
      <Section
        legend="Children"
        aside={
          shape === 'closed' &&
          issue.childStats && (
            <ChildProgress total={issue.childStats.total} closed={issue.childStats.closed} started={issue.childStats.started} />
          )
        }
      >
        <ChildGroups refs={deps.children} onNavigate={onNavigate} />
      </Section>
    ),

    notes: shown('notes') && proseSection('notes'),

    commits: <IssueCommits project={project} id={issue.id} openFirst={shape === 'closed'} />,

    acceptance: shown('acceptance') && (
      <Section legend="Acceptance">
        {editing === 'acceptance' ? (
          <div
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault()
                event.stopPropagation()
                cancelEditor()
              } else if (isSubmitEnter(event) && (event.metaKey || event.ctrlKey)) {
                event.preventDefault()
                saveAcceptance()
              }
            }}
          >
            <CriteriaEditor value={criteriaDraft} onChange={setCriteriaDraft} autoFocus />
            <div className="mt-2 flex justify-end gap-1.5">
              <button type="button" className="btn btn-quiet h-6 text-[11.5px]" onClick={cancelEditor}>
                Cancel
              </button>
              <button type="button" className="btn h-6 text-[11.5px]" aria-label="Save acceptance" onClick={saveAcceptance}>
                Save
              </button>
            </div>
            {confirmClear === 'acceptance' && (
              <ClearConfirm
                field="acceptance"
                onClear={() => commitEditor('acceptance', '')}
                onKeepEditing={() => setConfirmClear(null)}
              />
            )}
          </div>
        ) : (
          <div className="flex items-start gap-3">
            <ul className="min-w-0 flex-1 space-y-1.5">
              {criteria.map((line, i) => (
                <li key={i} className="flex items-start gap-2.5">
                  <span
                    className="mt-[3px] h-3 w-3 shrink-0 rounded-full border border-line-strong"
                    aria-hidden="true"
                  />
                  <span className="text-[12.5px] leading-[1.45] text-muted">{line}</span>
                </li>
              ))}
            </ul>
            <ProseEditButton field="acceptance" onEdit={openEditor} />
          </div>
        )}
      </Section>
    ),

    description: proseSection('description', PROSE_FOLD_LINES[shape]),

    design: shown('design') && proseSection('design', PROSE_FOLD_LINES[shape]),

    addFields: folded.length > 0 && (
      <div className="border-t border-line px-5 py-2.5">
        <div className="flex items-center gap-1.5" data-empty-fields="">
          {folded.map((field) => (
            <button
              key={field}
              type="button"
              className="chip"
              data-tone="neutral"
              data-outline="true"
              title={`Add ${field === 'acceptance' ? 'acceptance criteria' : field}`}
              onClick={() => openEditor(field)}
            >
              + {field}
            </button>
          ))}
        </div>
      </div>
    ),

    /* The parent epic's description carries the shared brief (diagnostic
       question, reference standard), so a child is not readable without one
       click to its parent. This card is that click. */
    parent: deps.parent && (
      <Section legend="Parent brief">
        <button
          type="button"
          onClick={() => onNavigate(deps.parent!.id)}
          className="group flex w-full items-start gap-2.5 rounded-md bg-sunken px-3 py-2.5 text-left ring-1 ring-line transition-colors duration-[--dur-fast] hover:bg-hover"
        >
          <StatusDot status={deps.parent.status} />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[12.5px] text-ink">{deps.parent.title}</span>
            <span className="mono mt-0.5 block text-[10.5px] text-faint">
              {deps.parent.id} · {statusLabel(deps.parent.status)}
            </span>
          </span>
          <span className="text-[11px] text-faint group-hover:text-muted">open →</span>
        </button>
      </Section>
    ),

    blockedBy: deps.blockedBy.length > 0 && (
      <Section legend="Blocked by" tone={waitingOn.length > 0 ? 'danger' : undefined}>
        <RefList refs={deps.blockedBy} onNavigate={onNavigate} loud={waitingOn.length > 0} />
      </Section>
    ),

    resolvedBlockers: resolvedBlockers.length > 0 && (
      <Section legend="Blocked by">
        <RefList refs={resolvedBlockers} onNavigate={onNavigate} />
      </Section>
    ),

    blocks: deps.blocks.length > 0 && (
      <Section legend="Blocks">
        <RefList refs={deps.blocks} onNavigate={onNavigate} />
      </Section>
    ),

    discoveredFrom: deps.discoveredFrom.length > 0 && (
      <Section legend="Discovered from">
        {/* Provenance, NOT a blocker — dashed rule and muted type so it
            never reads as something standing in the way. */}
        <p className="mb-2 text-[11px] text-faint">Audit trail. These do not affect readiness.</p>
        <div className="border-l border-dashed border-line pl-3">
          <RefList refs={deps.discoveredFrom} onNavigate={onNavigate} muted />
        </div>
      </Section>
    ),

    followUps: followUps.length > 0 && (
      <Section legend="Follow-ups filed">
        <RefList refs={followUps} onNavigate={onNavigate} />
      </Section>
    ),

    integrations: mounted.detailSections.map((section) => (
      <section.component key={section.id} project={project} issueId={issue.id} onOpenIssue={onNavigate} />
    )),

    comments: (
      <Section legend="Comments">
        {issue.comments.length > 0 && (
          <ul className="mb-3 space-y-3">
            {issue.comments.map((c) => (
              <li key={c.id}>
                <p className="mb-1 flex items-baseline gap-2">
                  <span className="text-[11.5px] font-medium text-ink">{c.author}</span>
                  <span className="mono text-[10.5px] text-faint" title={absoluteTime(c.created)}>
                    {relativeTime(c.created)}
                  </span>
                </p>
                <p className="text-[12.5px] leading-[1.5] text-muted">{c.text}</p>
              </li>
            ))}
          </ul>
        )}
        <CommentComposer project={project} id={issue.id} />
      </Section>
    ),

    history: issue.events.length > 0 && <History events={issue.events} />,
  }

  return (
    <>
      <SheetHeader id={issue.id} type={issue.type} onClose={onClose} step={step}>
        <CopyForAgentButton project={project} bead={{ ...issue, waitsOn: openBlockers(deps.blockedBy) }} />
        {issue.status === 'closed' ? (
          <button
            type="button"
            className="btn h-6 shrink-0 text-[11.5px] whitespace-nowrap"
            onClick={() =>
              reopen.mutate(
                { id: issue.id },
                {
                  onSuccess: () => toast.push({ tone: 'ok', title: `Reopened ${issue.id}` }),
                  onError: (err) => toast.error(`Could not reopen ${issue.id}`, err),
                },
              )
            }
          >
            {reopen.isPending ? 'Reopening…' : 'Reopen'}
          </button>
        ) : (
          <button
            type="button"
            className="btn h-6 shrink-0 text-[11.5px] whitespace-nowrap"
            onClick={() => setClosing(true)}
            title="bd close — a reason is required"
          >
            Close issue…
          </button>
        )}
        {staleClaim && (
          <button
            type="button"
            className="btn h-6 shrink-0 text-[11.5px] whitespace-nowrap"
            onClick={() => setReleasing(true)}
            title="A stale claim: nothing written for over 24 hours. Set it back to open and clear the assignee."
          >
            release
          </button>
        )}
        {mounted.issueActions.map((action) => (
          <action.component key={action.id} project={project} issue={issue} />
        ))}
      </SheetHeader>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="px-5 pt-4 pb-3.5">
          {titleDraft === null ? (
            <div className="flex items-start gap-3">
              <h2 className="min-w-0 flex-1 text-[15px] leading-snug font-semibold break-words text-ink">
                {issue.title}
              </h2>
              <button
                type="button"
                className="chip shrink-0"
                data-tone="neutral"
                data-outline="true"
                aria-label="Edit title"
                title="Edit title"
                onClick={() => setTitleDraft(issue.title)}
              >
                edit
              </button>
            </div>
          ) : (
            <TitleEditor
              value={titleDraft}
              onChange={setTitleDraft}
              onSave={saveTitle}
              onCancel={() => setTitleDraft(null)}
            />
          )}
          <TicketSummary project={project} issue={issue} now={now} />

          <div className="mt-3 space-y-1.5" data-sheet-fields="">
            <div className="flex items-center gap-2 *:shrink-0" data-sheet-row="">
              <button type="button" onClick={openMenu('status')} title="Change status (s)">
                <StatusChip status={issue.status} />
              </button>
              <button type="button" onClick={openMenu('priority')} title="Change priority (p)">
                <PriorityBadge priority={issue.priority} />
              </button>
              <Readiness issue={issue} now={now} />
              {issue.pinned && (
                <span className="chip" data-status="pinned">
                  pinned
                </span>
              )}
              <button
                type="button"
                className="flex min-w-0 shrink! items-center gap-1.5"
                onClick={openMenu('assignee')}
                title="Change assignee (a)"
              >
                <Assignee name={issue.assignee} size={16} />
                <span className={clsx('truncate text-[12px]', issue.assignee ? 'text-ink' : 'text-faint')}>
                  {issue.assignee || 'Unassigned'}
                </span>
              </button>
            </div>
            <div
              className="flex items-center gap-1.5 overflow-x-auto pr-[16px] [mask-image:linear-gradient(to_right,black_calc(100%-16px),transparent)] [scrollbar-width:none] *:shrink-0"
              data-sheet-row=""
            >
              {sortLabels(issue.labels, labelRules).map((label) => (
                <button key={label} type="button" onClick={openMenu('labels')} title="Edit labels (l)">
                  <LabelChip label={label} />
                </button>
              ))}
              <button
                type="button"
                className="chip"
                data-tone="neutral"
                data-outline="true"
                onClick={openMenu('labels')}
                title="Edit labels (l)"
              >
                + label
              </button>
              {issue.due && (
                <span className="chip" data-tone="neutral" data-fact="due">
                  due {dateOnly(issue.due)}
                </span>
              )}
              {issue.deferUntil && !deferShownAsReadiness(issue, now) && (
                <span className="chip" data-status="deferred" data-fact="defer">
                  deferred until {dateOnly(issue.deferUntil)}
                </span>
              )}
              {estimate && (
                <span className="chip" data-tone="neutral" data-fact="estimate" title={`${issue.estimate} minutes`}>
                  estimate {estimate}
                </span>
              )}
              {issue.owner && issue.owner !== issue.assignee && (
                <span className="text-[11.5px] whitespace-nowrap text-faint">owner {issue.owner}</span>
              )}
            </div>
          </div>
        </div>

        {SHEET_ORDER[shape].map((section) => (
          <Fragment key={section}>{sections[section]}</Fragment>
        ))}

        <div className="h-8" />
      </div>

      {menu && (
        <EditMenu
          project={project}
          request={menu}
          issues={[issue]}
          onClose={() => setMenu(null)}
          onRequestIssueClose={() => setClosing(true)}
        />
      )}

      {releasing && (
        <ReleaseDialog
          claims={[{ project, id: issue.id, title: issue.title, assignee: issue.assignee }]}
          onClose={() => setReleasing(false)}
        />
      )}

      {closing && (
        <CloseDialog
          project={project}
          ids={[issue.id]}
          onClose={() => setClosing(false)}
          onClosed={() => setClosing(false)}
        />
      )}
    </>
  )
}

function ProseTextEditor({
  field,
  value,
  onChange,
  onSave,
  onCancel,
  confirmClear,
  onKeepEditing,
  onClear,
}: {
  field: Exclude<ProseField, 'acceptance'>
  value: string
  onChange: (value: string) => void
  onSave: () => void
  onCancel: () => void
  confirmClear: boolean
  onKeepEditing: () => void
  onClear: () => void
}) {
  const label = field[0]!.toUpperCase() + field.slice(1)
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  useLayoutEffect(() => {
    const textarea = textareaRef.current
    if (!textarea) return
    textarea.focus()
    textarea.setSelectionRange(value.length, value.length)
  }, [])

  return (
    <div
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          onCancel()
        } else if (isSubmitEnter(event) && (event.metaKey || event.ctrlKey)) {
          event.preventDefault()
          onSave()
        }
      }}
    >
      <textarea
        ref={textareaRef}
        className="field min-h-[92px] w-full resize-y py-1.5"
        aria-label={label}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
      <div className="mt-2 flex justify-end gap-1.5">
        <button type="button" className="btn btn-quiet h-6 text-[11.5px]" onClick={onCancel}>
          Cancel
        </button>
        <button
          type="button"
          className="btn h-6 text-[11.5px]"
          aria-label={`Save ${field}`}
          onClick={onSave}
        >
          Save
        </button>
      </div>
      {confirmClear && (
        <ClearConfirm field={field} onClear={onClear} onKeepEditing={onKeepEditing} />
      )}
    </div>
  )
}

function ClearConfirm({
  field,
  onClear,
  onKeepEditing,
}: {
  field: ProseField
  onClear: () => void
  onKeepEditing: () => void
}) {
  return (
    <div className="mt-2 flex items-center gap-2 rounded-md bg-sunken px-2.5 py-2 ring-1 ring-line">
      <span className="mr-auto text-[11.5px] text-muted">This clears {field}.</span>
      <button type="button" className="btn btn-quiet h-6 text-[11.5px]" onClick={onKeepEditing}>
        Keep editing
      </button>
      <button type="button" className="btn h-6 text-[11.5px]" onClick={onClear}>
        Clear
      </button>
    </div>
  )
}

function TitleEditor({
  value,
  onChange,
  onSave,
  onCancel,
}: {
  value: string
  onChange: (value: string) => void
  onSave: () => void
  onCancel: () => void
}) {
  const inputRef = useRef<HTMLInputElement>(null)
  const blank = value.trim() === ''

  useLayoutEffect(() => {
    const input = inputRef.current
    if (!input) return
    input.focus()
    input.setSelectionRange(input.value.length, input.value.length)
  }, [])

  return (
    <div
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          onCancel()
        }
      }}
    >
      <input
        ref={inputRef}
        type="text"
        aria-label="Title"
        aria-invalid={blank || undefined}
        className="field w-full text-[15px] font-semibold"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (isSubmitEnter(event)) {
            event.preventDefault()
            onSave()
          }
        }}
      />
      <div className="mt-2 flex items-center justify-end gap-1.5">
        {blank && <span className="mr-auto text-[11.5px] text-danger">A title cannot be blank</span>}
        <button type="button" className="btn btn-quiet h-6 text-[11.5px]" onClick={onCancel}>
          Cancel
        </button>
        <button
          type="button"
          className="btn h-6 text-[11.5px]"
          aria-label="Save title"
          disabled={blank}
          onClick={onSave}
        >
          Save
        </button>
      </div>
    </div>
  )
}

function ProseEditButton({
  field,
  onEdit,
}: {
  field: ProseField
  onEdit: (field: ProseField) => void
}) {
  return (
    <button
      type="button"
      className="chip shrink-0"
      data-tone="neutral"
      data-outline="true"
      aria-label={`Edit ${field}`}
      onClick={() => onEdit(field)}
    >
      edit
    </button>
  )
}


/** The open blockers of a bead in work, each with who holds it. */
function WaitingOn({ refs, onNavigate }: { refs: IssueRef[]; onNavigate: (id: string) => void }) {
  return (
    <Section legend="Waiting on" tone="danger">
      <ul className="space-y-0.5" data-waiting-on="">
        {refs.map((ref) => (
          <li key={ref.id}>
            <button
              type="button"
              onClick={() => onNavigate(ref.id)}
              className="flex w-full items-center gap-2 rounded-sm bg-[color-mix(in_oklab,var(--danger)_8%,transparent)] py-1 pr-2 pl-1 text-left transition-colors duration-[--dur-fast] hover:bg-hover"
              title={`Open ${ref.id}`}
            >
              <StatusDot status={ref.status} />
              <PriorityBadge priority={ref.priority} />
              <span className="mono shrink-0 text-[10.5px] whitespace-nowrap text-faint">{ref.id}</span>
              <span className="min-w-0 flex-1 truncate text-[12px] text-ink" title={ref.title}>
                {ref.title}
              </span>
              <span className="shrink-0 text-[11px] whitespace-nowrap text-muted" data-ref-status="">
                {statusLabel(ref.status).toLowerCase()}
              </span>
              {ref.status === 'open' && ref.ready && (
                <span className="chip" data-tone="accent">
                  ready
                </span>
              )}
              <span className="flex max-w-[120px] shrink-0 items-center gap-1">
                <Assignee name={ref.assignee} size={14} />
                <span className={clsx('truncate text-[11px]', ref.assignee ? 'text-muted' : 'text-faint')} data-ref-assignee="">
                  {ref.assignee || 'unassigned'}
                </span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </Section>
  )
}

/**
 * A closed bead's close reason, read as its lead, with the exact time it
 * closed. How long ago and how long it took are on the line under the title.
 */
function Outcome({ issue }: { issue: Detail }) {
  const closedAt = issue.closed ?? issue.timing.closedAt
  const reason = issue.closeReason.trim()
  return (
    <Section legend="Outcome">
      {reason ? (
        <p className="text-[13px] leading-[1.5] break-words whitespace-pre-line text-ink" data-close-reason="">
          {reason}
        </p>
      ) : (
        <p className="text-[12.5px] text-faint" data-close-reason="">
          No close reason given
        </p>
      )}
      <p className="mt-1.5 text-[11.5px] text-muted" data-outcome-times="">
        {closedAt ? `closed ${absoluteTime(closedAt)}` : 'closed'}
      </p>
    </Section>
  )
}

function HealthReading({ health }: { health: NonNullable<Detail['health']> }) {
  return (
    <div className="flex items-start gap-2.5" data-health="">
      <InitiativeHealth health={health} />
      <p className="text-[12px] leading-relaxed text-muted">{health.explanation}</p>
    </div>
  )
}

/**
 * How far a bead's children have got: N of M closed, where the rest stand,
 * and for a dated epic whether that is on track.
 */
function ChildrenProgress({ issue }: { issue: Detail }) {
  const children = issue.deps.children
  if (children.length === 0) return null
  const groups = groupChildren(children)
  const total = issue.childStats?.total ?? children.length
  const closed = issue.childStats?.closed ?? groups.closed.length
  const started = issue.childStats?.started ?? groups.working.length
  const pct = (n: number) => (total > 0 ? `${Math.round((n / total) * 100)}%` : '0%')
  return (
    <Section legend="Progress">
      <p className="text-[13px] text-ink" data-progress="">
        <span className="font-semibold">
          {closed} of {total}
        </span>{' '}
        closed
      </p>
      <div
        className="mt-1.5 flex h-[4px] w-full overflow-hidden rounded-full bg-active"
        role="img"
        aria-label={`${closed} of ${total} children closed, ${started} started`}
      >
        <span className="block h-full bg-accent-muted" style={{ width: pct(closed) }} data-segment="closed" />
        <span className="block h-full" style={{ width: pct(started), background: 'var(--status-in-progress)' }} data-segment="started" />
      </div>
      <p className="mt-1.5 text-[11.5px] text-muted" data-progress-counts="">
        {groups.working.length} in progress · {groups.blocked.length} blocked · {groups.ready.length} ready
        {groups.deferred.length > 0 && ` · ${groups.deferred.length} deferred`}
      </p>
      {issue.due && issue.health && (
        <div className="mt-2.5">
          <HealthReading health={issue.health} />
        </div>
      )}
    </Section>
  )
}

/** Children by where they stand; closed ones fold when there are many. */
function ChildGroups({ refs, onNavigate }: { refs: IssueRef[]; onNavigate: (id: string) => void }) {
  const [closedOpen, setClosedOpen] = useState(false)
  const listId = useId()
  const groups = groupChildren(refs)
  return (
    <div className="space-y-2.5">
      {CHILD_GROUPS.filter((group) => groups[group].length > 0).map((group) => {
        const members = groups[group]
        const foldable = group === 'closed' && members.length > CLOSED_CHILDREN_SHOWN
        const open = !foldable || closedOpen
        const heading = `${CHILD_GROUP_LABEL[group]} · ${members.length}`
        return (
          <div key={group} data-child-group={group}>
            {foldable ? (
              <button
                type="button"
                className="mb-1 flex items-baseline gap-1.5 text-[11px] text-faint hover:text-muted"
                aria-expanded={closedOpen}
                aria-controls={listId}
                onClick={() => setClosedOpen(!closedOpen)}
              >
                <span>{heading}</span>
                <span aria-hidden="true">{closedOpen ? '▾' : '▸'}</span>
              </button>
            ) : (
              <p className="mb-1 text-[11px] text-faint">{heading}</p>
            )}
            {open && (
              <ul id={foldable ? listId : undefined} className="space-y-0.5">
                {members.map((ref) => (
                  <ChildRow key={ref.id} child={ref} onNavigate={onNavigate} />
                ))}
              </ul>
            )}
          </div>
        )
      })}
    </div>
  )
}

function ChildRow({ child, onNavigate }: { child: IssueRef; onNavigate: (id: string) => void }) {
  const reason = child.status === 'closed' ? child.closeReason?.trim() : ''
  return (
    <li>
      <button
        type="button"
        onClick={() => onNavigate(child.id)}
        className="w-full rounded-sm py-1 pr-2 pl-1 text-left transition-colors duration-[--dur-fast] hover:bg-hover"
      >
        <span className="flex items-center gap-2">
          <StatusDot status={child.status} />
          <PriorityBadge priority={child.priority} />
          <span className="mono min-w-[70px] shrink-0 text-[10.5px] whitespace-nowrap text-faint" data-ref-id="">
            {child.id}
          </span>
          <span className="min-w-0 flex-1 truncate text-[12px] text-muted" title={child.title}>
            {child.title}
          </span>
          <span className="shrink-0 text-[11px] whitespace-nowrap text-faint" data-ref-status="">
            {statusLabel(child.status).toLowerCase()}
          </span>
        </span>
        {reason && (
          <span className="mt-0.5 block truncate pl-5 text-[11px] text-muted" title={reason} data-close-reason="">
            {reason}
          </span>
        )}
      </button>
    </li>
  )
}

function RefList({
  refs,
  onNavigate,
  loud,
  muted,
}: {
  refs: IssueRef[]
  onNavigate: (id: string) => void
  loud?: boolean
  muted?: boolean
}) {
  return (
    <ul className="space-y-0.5">
      {refs.map((ref) => (
        <li key={ref.id}>
          <button
            type="button"
            onClick={() => onNavigate(ref.id)}
            className={clsx(
              'flex w-full items-center gap-2 rounded-sm py-1 pr-2 pl-1 text-left transition-colors duration-[--dur-fast] hover:bg-hover',
              loud && 'bg-[color-mix(in_oklab,var(--danger)_8%,transparent)]',
            )}
          >
            <StatusDot status={ref.status} />
            <PriorityBadge priority={ref.priority} />
            <span className="mono min-w-[70px] shrink-0 text-[10.5px] whitespace-nowrap text-faint">
              {ref.id}
            </span>
            <span
              className={clsx(
                'min-w-0 flex-1 truncate text-[12px]',
                muted ? 'text-faint' : 'text-muted',
              )}
              title={ref.title}
            >
              {ref.title}
            </span>
            {ref.status === 'open' && ref.ready && (
              <span className="chip" data-tone="accent">
                ready
              </span>
            )}
          </button>
        </li>
      ))}
    </ul>
  )
}

const EVENT_LABEL: Record<string, string> = {
  created: 'created',
  status_changed: 'status',
  priority_changed: 'priority',
  assignee_changed: 'assignee',
  closed: 'closed',
  reopened: 'reopened',
  commented: 'comment',
}

function EventRow({ event }: { event: IssueEvent }) {
  const label = EVENT_LABEL[event.type] ?? event.type.replace(/_/g, ' ')
  const change = describeEvent(event)

  return (
    <li className="flex items-baseline gap-2 text-[11.5px]">
      <span className="w-[62px] shrink-0 text-faint">{label}</span>
      {change ? (
        <span className="mono min-w-0 flex-1 truncate text-muted" title={change}>
          {change}
        </span>
      ) : (
        <span className="min-w-0 flex-1" />
      )}
      {event.actor && <span className="shrink-0 text-faint">{event.actor}</span>}
      <span className="mono shrink-0 text-faint" title={absoluteTime(event.created)}>
        {relativeTime(event.created)}
      </span>
    </li>
  )
}

function History({ events }: { events: IssueEvent[] }) {
  const [open, setOpen] = useState(false)
  const listId = useId()
  const sorted = [...events].sort((a, b) => Date.parse(b.created) - Date.parse(a.created))
  return (
    <section className="border-t border-line px-5 py-3.5">
      <button
        type="button"
        className="flex items-baseline gap-1.5 text-[11.5px] text-faint hover:text-muted"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen(!open)}
      >
        <span className="legend">History</span>
        <span>{` · ${events.length} ${events.length === 1 ? 'event' : 'events'}`}</span>
        <span aria-hidden="true">{open ? '▾' : '▸'}</span>
      </button>
      {open && (
        <ol id={listId} className="mt-2.5 space-y-1">
          {sorted.map((e, i) => (
            <EventRow key={`${e.type}-${e.created}-${i}`} event={e} />
          ))}
        </ol>
      )}
    </section>
  )
}

function Readiness({ issue, now }: { issue: Detail; now: number }) {
  const blockers = openBlockerCount(issue)
  if (blockers > 0) {
    return (
      <span className="chip" data-tone="danger" data-solid="true">
        blocked by {blockers}
      </span>
    )
  }
  if (issue.status !== 'open') return null
  if (issue.ready) {
    return (
      <span className="chip" data-tone="accent">
        ready
      </span>
    )
  }
  if (deferShownAsReadiness(issue, now)) return <DeferredChip issue={issue} />
  return (
    <span className="chip" data-tone="neutral" title="bd does not list it as ready, and no open blocker of its own is listed">
      not ready
    </span>
  )
}

function deferShownAsReadiness(issue: Detail, now: number): boolean {
  return issue.status === 'open' && openBlockerCount(issue) === 0 && notReadyReason(issue, now) === 'deferred'
}
