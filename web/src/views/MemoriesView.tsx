import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useParams } from 'react-router-dom'
import { ApiError } from '@/api/client'
import { useMemories, useWriteBlock } from '@/api/hooks'
import { useCreateMemory, useForgetMemory, useSaveMemory } from '@/api/mutations'
import type { Memory, Project } from '@/api/types'
import { Dialog, Field } from '@/components/Dialog'
import { FoldedProse } from '@/components/FoldedProse'
import { useInteractionLock } from '@/components/Live'
import { ReadOnlyNote } from '@/components/ReadOnlyBadge'
import { TopBar } from '@/components/TopBar'
import { useToast } from '@/components/Toast'
import { EmptyState, ErrorState, UnreachableState } from '@/components/states'
import { useShortcuts } from '@/keyboard/useShortcuts'
import { isSubmitEnter } from '@/lib/enter'
import { filterMemories, memoryTotal } from '@/lib/memories'

export const MEMORIES_INTRO = 'bd gives every agent session these notes at its start (bd prime).'

const MEMORY_GRID =
  'grid items-start gap-3 grid-cols-1 @min-[1100px]:grid-cols-2 @min-[1800px]:grid-cols-3'

const MEMORY_CARD = 'min-w-0 rounded-md border border-line bg-raised px-3 py-2.5'

const READING_WIDTH = 'max-w-[75ch] text-[12.5px] [overflow-wrap:anywhere]'

/**
 * The project's bd memories: read every one, edit its content, delete it, or
 * add a new one. Every write goes through bd (`remember`, `forget`).
 */
export function MemoriesView({ projects }: { projects: Project[] }) {
  const { project: projectName = '' } = useParams<{ project: string }>()
  return <ProjectMemories key={projectName} projectName={projectName} projects={projects} />
}

function ProjectMemories({ projectName, projects }: { projectName: string; projects: Project[] }) {
  const project = projects.find((candidate) => candidate.name === projectName)
  const query = useMemories(projectName, Boolean(project?.reachable))
  const writeBlock = useWriteBlock(projectName)
  const save = useSaveMemory(projectName)
  const forget = useForgetMemory(projectName)
  const toast = useToast()

  const [filter, setFilter] = useState('')
  const [drafts, setDrafts] = useState<ReadonlyMap<string, string>>(() => new Map())
  const [confirming, setConfirming] = useState<Memory | null>(null)
  const [forgetError, setForgetError] = useState<ApiError | null>(null)
  const [creating, setCreating] = useState(false)
  const filterRef = useRef<HTMLInputElement>(null)

  const editing = drafts.size > 0
  useInteractionLock(editing || confirming !== null || creating)

  const memories = useMemo(() => query.data ?? [], [query.data])
  const shown = useMemo(() => filterMemories(memories, filter), [memories, filter])
  const canWrite = writeBlock === null && Boolean(project?.reachable)
  const writing = save.isPending || forget.isPending

  const openCreate = () => {
    if (canWrite && !writing) setCreating(true)
  }
  const closeCreate = useCallback(() => setCreating(false), [])
  const forgetPending = useRef(false)
  forgetPending.current = forget.isPending
  const closeConfirm = useCallback(() => {
    if (!forgetPending.current) setConfirming(null)
  }, [])

  useShortcuts(
    {
      'memories.filter': (event) => {
        event.preventDefault()
        filterRef.current?.focus()
      },
      'memories.create': (event) => {
        event.preventDefault()
        openCreate()
      },
    },
    !editing && confirming === null && !creating,
  )

  const setDraft = (key: string, content: string) => setDrafts((open) => new Map(open).set(key, content))
  const closeEdit = (key: string) =>
    setDrafts((open) => {
      const next = new Map(open)
      next.delete(key)
      return next
    })

  const startEdit = (memory: Memory) => {
    if (writing || drafts.has(memory.key)) return
    setDraft(memory.key, memory.content)
  }

  const saveEdit = (memory: Memory) => {
    const content = drafts.get(memory.key)
    if (content === undefined || content.trim() === '' || writing) return
    if (content === memory.content) {
      closeEdit(memory.key)
      return
    }
    save.mutate(
      { key: memory.key, content },
      {
        onSuccess: () => {
          closeEdit(memory.key)
          toast.push({ tone: 'ok', title: `Saved memory ${memory.key}` })
        },
        onError: (error) => toast.error(`Could not save memory ${memory.key}`, error),
      },
    )
  }

  const confirmForget = async () => {
    if (!confirming || forget.isPending) return
    setForgetError(null)
    try {
      await forget.mutateAsync(confirming.key)
      toast.push({ tone: 'ok', title: `Deleted memory ${confirming.key}` })
      setConfirming(null)
    } catch (error) {
      setForgetError(asApiError(error, 'The memory could not be deleted'))
    }
  }

  if (!project) {
    return <EmptyState title="Project not found" detail={<span className="mono">{projectName}</span>} />
  }

  const body = () => {
    if (!project.reachable) {
      return <UnreachableState project={project.name} reason={project.reason} workdir={project.workdir} />
    }
    if (query.isPending) return <MemoriesSkeleton />
    if (query.isError) {
      return <ErrorState error={withStderr(query.error)} onRetry={() => void query.refetch()} />
    }
    if (memories.length === 0) {
      return (
        <EmptyState
          title="No memories yet"
          detail={
            <>
              {MEMORIES_INTRO} An agent adds one with <span className="mono">bd remember</span>; you
              can add one here.
            </>
          }
          action={
            canWrite ? (
              <button type="button" className="btn" onClick={openCreate}>
                New memory
              </button>
            ) : undefined
          }
        />
      )
    }

    return (
      <div className="h-full overflow-y-auto">
        <div className="@container px-4 py-3">
          <p className="mb-3 text-[12px] leading-relaxed text-muted">{MEMORIES_INTRO}</p>
          <div className="mb-3 flex flex-wrap items-center gap-3">
            <label className="flex items-center">
              <span className="sr-only">Filter memories</span>
              <input
                ref={filterRef}
                type="search"
                className="field w-[260px]"
                placeholder="Filter by key or content  /"
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') {
                    event.preventDefault()
                    if (filter) setFilter('')
                    else event.currentTarget.blur()
                  }
                }}
              />
            </label>
            <span className="mono text-[11px] text-faint" role="status" data-total>
              {memoryTotal(shown.length, memories.length)}
            </span>
          </div>

          {shown.length === 0 ? (
            <EmptyState
              title="No memory matches the filter"
              detail={<span className="mono">{filter}</span>}
              action={
                <button type="button" className="btn btn-quiet" onClick={() => setFilter('')}>
                  Clear filter
                </button>
              }
            />
          ) : (
            <ul className={MEMORY_GRID} aria-label="Memories">
              {shown.map((memory) => (
                <MemoryRow
                  key={memory.key}
                  memory={memory}
                  draft={drafts.get(memory.key)}
                  saving={save.isPending && save.variables?.key === memory.key}
                  writing={writing}
                  writeBlock={
                    !canWrite
                      ? (writeBlock ?? 'This project is not reachable.')
                      : writing
                        ? 'Wait for the save to finish.'
                        : null
                  }
                  onDraft={(content) => setDraft(memory.key, content)}
                  onEdit={() => startEdit(memory)}
                  onSave={() => saveEdit(memory)}
                  onCancel={() => closeEdit(memory.key)}
                  onDelete={() => {
                    setForgetError(null)
                    setConfirming(memory)
                  }}
                />
              ))}
            </ul>
          )}
        </div>
      </div>
    )
  }

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col">
      <TopBar project={project} current="memories">
        <button
          type="button"
          className="btn h-7"
          disabled={!canWrite || writing}
          title={writeBlock ?? 'New memory (c)'}
          onClick={openCreate}
        >
          New memory
        </button>
      </TopBar>

      <div className="min-h-0 flex-1">{body()}</div>

      {confirming && (
        <Dialog
          title="Delete this memory?"
          subtitle="bd forget removes it, and no agent session gets it from then on."
          onClose={closeConfirm}
          width={560}
          footer={
            <>
              <button
                type="button"
                className="btn btn-quiet"
                disabled={forget.isPending}
                onClick={() => setConfirming(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn text-danger"
                data-secondary
                disabled={forget.isPending}
                onClick={() => void confirmForget()}
              >
                {forget.isPending ? 'Deleting…' : `Delete ${confirming.key}`}
              </button>
            </>
          }
        >
          <p className="legend mb-1">Key</p>
          <p className="mono mb-3 text-[12px] text-ink [overflow-wrap:anywhere]" data-confirm-key>
            {confirming.key}
          </p>
          <p className="legend mb-1">Content</p>
          <p className="line-clamp-4 whitespace-pre-wrap text-[12px] leading-relaxed text-muted">
            {confirming.content}
          </p>
          {forgetError && <WriteRefusal error={forgetError} />}
        </Dialog>
      )}

      {creating && <CreateMemoryDialog project={project.name} onClose={closeCreate} />}
    </div>
  )
}

function MemoryRow({
  memory,
  draft,
  saving,
  writing,
  writeBlock,
  onDraft,
  onEdit,
  onSave,
  onCancel,
  onDelete,
}: {
  memory: Memory
  draft: string | undefined
  saving: boolean
  writing: boolean
  writeBlock: string | null
  onDraft: (value: string) => void
  onEdit: () => void
  onSave: () => void
  onCancel: () => void
  onDelete: () => void
}) {
  const editing = draft !== undefined
  return (
    <li className={MEMORY_CARD} data-memory={memory.key}>
      <div className="mb-1.5 flex items-start gap-3">
        <h3 className="mono min-w-0 flex-1 text-[12px] font-medium text-ink [overflow-wrap:anywhere]">
          {memory.key}
        </h3>
        {!editing && (
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              className="chip disabled:cursor-not-allowed disabled:opacity-45"
              data-tone="neutral"
              data-outline="true"
              aria-label={`Edit memory ${memory.key}`}
              disabled={writeBlock !== null}
              title={writeBlock ?? undefined}
              onClick={onEdit}
            >
              edit
            </button>
            <button
              type="button"
              className="chip disabled:cursor-not-allowed disabled:opacity-45"
              data-tone="danger"
              data-outline="true"
              aria-label={`Delete memory ${memory.key}`}
              disabled={writeBlock !== null}
              title={writeBlock ?? undefined}
              onClick={onDelete}
            >
              delete
            </button>
          </div>
        )}
      </div>
      {editing ? (
        <MemoryEditor
          memoryKey={memory.key}
          value={draft}
          saving={saving}
          writing={writing}
          onChange={onDraft}
          onSave={onSave}
          onCancel={onCancel}
        />
      ) : (
        <div className={READING_WIDTH} data-memory-prose>
          <FoldedProse value={memory.content} />
        </div>
      )}
    </li>
  )
}

function MemoryEditor({
  memoryKey,
  value,
  saving,
  writing,
  onChange,
  onSave,
  onCancel,
}: {
  memoryKey: string
  value: string
  saving: boolean
  writing: boolean
  onChange: (value: string) => void
  onSave: () => void
  onCancel: () => void
}) {
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const blank = value.trim() === ''

  useLayoutEffect(() => {
    const textarea = textareaRef.current
    if (!textarea) return
    textarea.focus()
    textarea.setSelectionRange(textarea.value.length, textarea.value.length)
  }, [])

  return (
    <div
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          if (!saving) onCancel()
        } else if (isSubmitEnter(event) && (event.metaKey || event.ctrlKey)) {
          event.preventDefault()
          onSave()
        }
      }}
    >
      <textarea
        ref={textareaRef}
        className="field w-full resize-y py-1.5 [overflow-wrap:anywhere]"
        style={{ minHeight: '10em', paddingInlineEnd: 'max(8px, calc(100% - 80ch))' }}
        aria-label={`Content of memory ${memoryKey}`}
        aria-invalid={blank || undefined}
        readOnly={saving}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
      <div className="mt-2 flex flex-wrap items-center justify-end gap-1.5">
        <span className="mr-auto min-w-0 text-[11px] text-faint [overflow-wrap:anywhere]">
          {blank ? (
            <span className="text-danger">A memory cannot be empty; delete it instead</span>
          ) : (
            <>
              The key <span className="mono">{memoryKey}</span> stays as it is · ⌘↩ saves · Esc cancels
            </>
          )}
        </span>
        <button type="button" className="btn btn-quiet h-6 text-[11.5px]" disabled={saving} onClick={onCancel}>
          Cancel
        </button>
        <button
          type="button"
          className="btn h-6 text-[11.5px]"
          aria-label={`Save memory ${memoryKey}`}
          disabled={blank || writing}
          title={writing && !saving ? 'Wait for the save to finish.' : undefined}
          onClick={onSave}
        >
          {saving ? 'Saving…' : 'Save'}
        </button>
      </div>
    </div>
  )
}

function CreateMemoryDialog({ project, onClose }: { project: string; onClose: () => void }) {
  const create = useCreateMemory(project)
  const writeBlock = useWriteBlock(project)
  const toast = useToast()
  const [content, setContent] = useState('')
  const [key, setKey] = useState('')
  const [error, setError] = useState<ApiError | null>(null)
  const pending = useRef(false)
  pending.current = create.isPending
  const close = useCallback(() => {
    if (!pending.current) onClose()
  }, [onClose])
  const blank = content.trim() === ''
  const blankKey = key !== '' && key.trim() === ''
  const disabled = blank || blankKey || create.isPending || writeBlock !== null

  const submit = async () => {
    if (disabled) return
    setError(null)
    try {
      const memory = await create.mutateAsync(key === '' ? { content } : { content, key })
      toast.push({ tone: 'ok', title: `Added memory ${memory.key}` })
      onClose()
    } catch (err) {
      setError(asApiError(err, 'The memory could not be added'))
    }
  }

  return (
    <Dialog
      title="New memory"
      subtitle={MEMORIES_INTRO}
      onClose={close}
      width={560}
      footer={
        <>
          <button type="button" className="btn btn-quiet" data-secondary disabled={create.isPending} onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn" disabled={disabled} onClick={() => void submit()}>
            {create.isPending ? 'Adding…' : 'Add memory'}
          </button>
        </>
      }
    >
      <div
        className="space-y-4"
        onKeyDown={(event) => {
          if (isSubmitEnter(event) && (event.metaKey || event.ctrlKey)) {
            event.preventDefault()
            void submit()
          }
        }}
      >
        {writeBlock && <ReadOnlyNote reason={writeBlock} />}
        <Field label="Content">
          <textarea
            className="field w-full resize-y py-1.5"
            style={{ minHeight: 120 }}
            aria-label="Memory content"
            readOnly={create.isPending}
            value={content}
            onChange={(event) => setContent(event.target.value)}
          />
        </Field>
        <Field
          label="Key (optional)"
          hint={
            blankKey
              ? 'A key cannot be only spaces.'
              : 'Leave it empty and the key is made from the content’s first words, as bd does. A key cannot be changed later.'
          }
        >
          <input
            type="text"
            className="field mono w-full"
            aria-label="Memory key"
            placeholder="e.g. dolt-phantoms"
            readOnly={create.isPending}
            value={key}
            onChange={(event) => setKey(event.target.value)}
          />
        </Field>
        {error && <WriteRefusal error={error} />}
      </div>
    </Dialog>
  )
}

function WriteRefusal({ error }: { error: ApiError }) {
  return (
    <div role="alert" className="mt-3 rounded-md border border-[color:var(--status-blocked)]/35 bg-sunken p-3">
      <p className="mb-1 text-[11.5px] font-medium text-ink">{error.message}</p>
      {error.stderr && (
        <pre className="overflow-auto whitespace-pre-wrap text-[11px] leading-relaxed text-muted">{error.stderr}</pre>
      )}
    </div>
  )
}

function MemoriesSkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading memories" className="@container h-full overflow-hidden px-4 py-3">
      <div className="shimmer mb-3 h-2.5 w-72 max-w-full rounded-xs" />
      <div className="mb-3 flex items-center gap-3">
        <div className="shimmer h-7 w-[260px] max-w-full rounded-md" />
        <div className="shimmer h-2.5 w-20 rounded-xs" />
      </div>
      <div className={MEMORY_GRID}>
        {[3, 2, 4, 2, 3, 4].map((lines, i) => (
          <div key={i} className={`${MEMORY_CARD} space-y-2`}>
            <div className="shimmer h-2.5 w-32 max-w-full rounded-xs" />
            {Array.from({ length: lines }).map((_, j) => (
              <div key={j} className="shimmer h-2.5 rounded-xs" style={{ width: `${92 - j * 13}%` }} />
            ))}
          </div>
        ))}
      </div>
    </div>
  )
}

function withStderr(error: ApiError): ApiError {
  return error.stderr ? new ApiError(error.detail, error.status, { stderr: error.stderr, body: error.body }) : error
}

function asApiError(error: unknown, fallback: string): ApiError {
  return error instanceof ApiError ? error : new ApiError(fallback, 0, { cause: error })
}
