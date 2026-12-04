import { Component, type ReactNode } from 'react'
import { useIssueCommits } from '@/api/hooks'
import type { IssueCommit } from '@/api/types'
import { Section } from '@/components/DetailSection'
import { absoluteTime, relativeTime } from '@/lib/time'

const SHORT_SHA = 7

/**
 * The commits whose message names this issue, as one detail row.
 *
 * Renders nothing unless the server has answered that git is available: a
 * project with no git history has no Commits row, and a pending or failed read
 * (including a failed refetch after a good one, or a read that throws while
 * rendering) never costs the rest of the sheet.
 */
export function IssueCommits({ project, id }: { project: string; id: string }) {
  return (
    <Contained key={`${project}/${id}`}>
      <CommitsRow project={project} id={id} />
    </Contained>
  )
}

function CommitsRow({ project, id }: { project: string; id: string }) {
  const { data, isError } = useIssueCommits(project, id)
  if (isError || !data?.available) return null

  return (
    <Section legend="Commits">
      {data.commits.length === 0 ? (
        <p className="text-[12px] text-faint">No commit names this bead yet</p>
      ) : (
        <ol className="space-y-1">
          {data.commits.map((commit) => (
            <CommitLine key={commit.sha} commit={commit} />
          ))}
        </ol>
      )}
    </Section>
  )
}

function CommitLine({ commit }: { commit: IssueCommit }) {
  return (
    <li className="flex items-baseline gap-2 text-[11.5px]">
      <span className="mono shrink-0 text-faint">{commit.sha.slice(0, SHORT_SHA)}</span>
      <span className="min-w-0 flex-1 truncate text-muted" title={commit.subject}>
        {commit.subject}
      </span>
      <span className="shrink-0 text-faint">{commit.author}</span>
      <span className="mono shrink-0 text-faint" title={absoluteTime(commit.authoredAt)}>
        {relativeTime(commit.authoredAt)}
      </span>
    </li>
  )
}

class Contained extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  render() {
    return this.state.failed ? null : this.props.children
  }
}
