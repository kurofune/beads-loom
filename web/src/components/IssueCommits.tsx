import { useId, useState, type ReactNode } from 'react'
import { useCommitChanges, useIssueCommits } from '@/api/hooks'
import type { CommitChanges, CommitFile, IssueCommit } from '@/api/types'
import { Contained } from '@/components/Contained'
import { Section } from '@/components/DetailSection'
import { patchLines, type PatchLineKind } from '@/lib/patch'
import { absoluteTime, relativeTime } from '@/lib/time'

const SHORT_SHA = 7

/**
 * The commits whose message names this issue, as one detail row.
 *
 * Renders nothing unless the server has answered that git is available: a
 * project with no git history has no Commits row, and a pending or failed first
 * read (or a read that throws while rendering) never costs the rest of the
 * sheet. A failed refetch after a good read keeps the last good list.
 *
 * Each commit opens in place to show what it changed. Which commits are open
 * is held here by sha, above the list, so a refetch of the list or of the
 * issue never closes one, nor does a refetch that fails. With `openFirst` the
 * first commit listed opens once, when it is first seen; a newer commit that
 * arrives later neither closes it nor opens itself, and a commit the reader
 * closed stays closed.
 */
export function IssueCommits({ project, id, openFirst = false }: { project: string; id: string; openFirst?: boolean }) {
  return (
    <Contained key={`${project}/${id}`}>
      <CommitsRow project={project} id={id} openFirst={openFirst} />
    </Contained>
  )
}

function CommitsRow({ project, id, openFirst }: { project: string; id: string; openFirst: boolean }) {
  const { data } = useIssueCommits(project, id)
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set())
  const [openedFirst, setOpenedFirst] = useState(false)
  if (!data?.available) return null

  const firstSha = data.commits[0]?.sha
  if (openFirst && !openedFirst && firstSha) {
    setOpenedFirst(true)
    setOpen((current) => new Set(current).add(firstSha))
  }

  const toggle = (sha: string) =>
    setOpen((current) => {
      const next = new Set(current)
      if (!next.delete(sha)) next.add(sha)
      return next
    })

  return (
    <Section legend="Commits">
      {data.commits.length === 0 ? (
        <p className="text-[12px] text-faint">No commit names this bead yet</p>
      ) : (
        <ol className="space-y-1">
          {data.commits.map((commit) => (
            <CommitLine
              key={commit.sha}
              project={project}
              commit={commit}
              open={open.has(commit.sha)}
              onToggle={() => toggle(commit.sha)}
            />
          ))}
        </ol>
      )}
    </Section>
  )
}

function CommitLine({
  project,
  commit,
  open,
  onToggle,
}: {
  project: string
  commit: IssueCommit
  open: boolean
  onToggle: () => void
}) {
  const panelId = useId()
  return (
    <li className="min-w-0">
      <button
        type="button"
        className="flex w-full items-baseline gap-2 rounded-sm py-0.5 text-left text-[11.5px] transition-colors hover:bg-hover"
        onClick={onToggle}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        title={open ? 'Hide what this commit changed' : 'Show what this commit changed'}
      >
        <span className="w-2.5 shrink-0 text-[10px] text-faint" aria-hidden="true">
          {open ? '▾' : '▸'}
        </span>
        <span className="mono shrink-0 text-faint">{commit.sha.slice(0, SHORT_SHA)}</span>
        <span className="min-w-0 flex-1 truncate text-muted" title={commit.subject}>
          {commit.subject}
        </span>
        <span className="shrink-0 text-faint">{commit.author}</span>
        <span className="mono shrink-0 text-faint" title={absoluteTime(commit.authoredAt)}>
          {relativeTime(commit.authoredAt)}
        </span>
      </button>
      {open && (
        <div id={panelId} className="mt-1 mb-2.5 min-w-0 pl-4">
          <CommitChangesView project={project} sha={commit.sha} />
        </div>
      )}
    </li>
  )
}

function CommitChangesView({ project, sha }: { project: string; sha: string }) {
  const { data, isError } = useCommitChanges(project, sha)
  if (isError) return <Quiet>Could not read this commit</Quiet>
  if (!data) return <Quiet>Loading changes</Quiet>
  return <Changes changes={data} />
}

function Quiet({ children }: { children: ReactNode }) {
  return <p className="text-[11.5px] text-faint">{children}</p>
}

function Changes({ changes }: { changes: CommitChanges }) {
  return (
    <div className="min-w-0 space-y-2" data-commit-changes="">
      <div className="space-y-0.5" data-files="">
        {changes.files.map((file) => (
          <FileLine key={file.path} file={file} />
        ))}
        {changes.moreFiles > 0 && (
          <p className="text-[11px] text-faint" data-more-files="">
            and {changes.moreFiles} more {changes.moreFiles === 1 ? 'file' : 'files'}
          </p>
        )}
      </div>
      {changes.patchTooLarge ? (
        <Quiet>This diff is too large to show here</Quiet>
      ) : (
        changes.patch !== '' && <Patch patch={changes.patch} />
      )}
    </div>
  )
}

function FileLine({ file }: { file: CommitFile }) {
  return (
    <p className="flex min-w-0 items-baseline gap-2 text-[11px]" data-file="">
      <span className="mono min-w-0 flex-1 break-all text-muted">{file.path}</span>
      {file.binary ? (
        <span className="shrink-0 text-faint">binary</span>
      ) : (
        <>
          <span className="mono shrink-0 text-ok">+{file.added}</span>
          <span className="mono shrink-0 text-danger">-{file.removed}</span>
        </>
      )}
    </p>
  )
}

const LINE_TONE: Record<PatchLineKind, string> = {
  added: 'text-ok',
  removed: 'text-danger',
  hunk: 'text-faint',
  header: 'text-faint',
  context: 'text-muted',
}

function Patch({ patch }: { patch: string }) {
  return (
    <pre
      className="mono max-h-[480px] max-w-full overflow-auto rounded-sm bg-sunken px-2.5 py-2 text-[11px] leading-[1.5] whitespace-pre"
      data-patch=""
    >
      {patchLines(patch).map((line, i) => (
        <div key={i} className={LINE_TONE[line.kind]} data-kind={line.kind}>
          {line.text === '' ? ' ' : line.text}
        </div>
      ))}
    </pre>
  )
}
