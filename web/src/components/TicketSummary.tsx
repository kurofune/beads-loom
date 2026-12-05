import { Fragment, type ReactNode } from 'react'
import { useIssueCommits } from '@/api/hooks'
import type { IssueDetail } from '@/api/types'
import { Contained } from '@/components/Contained'
import { commitsPart, ticketSummary } from '@/lib/summary'

const Sep = () => <span>{' · '}</span>

/**
 * A part stays whole when it fits on a line and wraps inside itself only when
 * it is wider than the sheet, so a long custom status never scrolls sideways.
 */
const Part = ({ part, title, children }: { part: string; title?: string; children: ReactNode }) => (
  <span className="inline-block max-w-full [overflow-wrap:anywhere]" data-part={part} title={title}>
    {children}
  </span>
)

/**
 * One line under the ticket title that says where the ticket stands, so the
 * sheet answers that before any scrolling. Plain text, not chips: every fact
 * here is edited (if at all) in its own section below.
 *
 * The commit count reads the Commits row's own query (same key, same cache),
 * and sits in its own boundary so a failed or absent read only drops that part.
 */
export function TicketSummary({ project, issue, now }: { project: string; issue: IssueDetail; now: number }) {
  const parts = ticketSummary(issue, now)
  return (
    <p className="mt-1.5 text-[11.5px] leading-relaxed break-words text-muted" data-ticket-summary="">
      {parts.map((part, i) => (
        <Fragment key={part.key}>
          {i > 0 && <Sep />}
          <Part part={part.key} title={part.title}>
            {part.text}
          </Part>
        </Fragment>
      ))}
      <Contained key={`${project}/${issue.id}`}>
        <CommitsCount project={project} id={issue.id} />
      </Contained>
    </p>
  )
}

function CommitsCount({ project, id }: { project: string; id: string }) {
  const { data } = useIssueCommits(project, id)
  const text = commitsPart(data)
  if (text === null) return null
  return (
    <>
      <Sep />
      <Part part="commits">{text}</Part>
    </>
  )
}
