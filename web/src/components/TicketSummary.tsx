import { Fragment, type ReactNode } from 'react'
import { useIssueCommits } from '@/api/hooks'
import type { IssueDetail } from '@/api/types'
import { Contained } from '@/components/Contained'
import { commitsPart, summaryTimes, ticketSummary } from '@/lib/summary'

const Sep = () => <span>{' · '}</span>

/**
 * A part stays whole when it fits on a line and wraps inside itself only when
 * it is wider than the sheet, so a long custom status never scrolls sideways.
 */
const Part = ({ part, children }: { part: string; children: ReactNode }) => (
  <span className="inline-block max-w-full [overflow-wrap:anywhere]" data-part={part}>
    {children}
  </span>
)

/**
 * One line under the ticket title that says where the ticket stands, so the
 * sheet answers that before any scrolling. Plain text, not chips: every fact
 * here is edited (if at all) from the chips under it. Its tooltip carries the
 * exact created, updated, started and closed times, so the sheet needs no
 * Dates row that repeats this line.
 *
 * The commit count reads the Commits row's own query (same key, same cache),
 * and sits in its own boundary so a failed or absent read only drops that part.
 */
export function TicketSummary({ project, issue, now }: { project: string; issue: IssueDetail; now: number }) {
  const parts = ticketSummary(issue, now)
  return (
    <p
      className="mt-1.5 text-[11.5px] leading-relaxed break-words text-muted"
      data-ticket-summary=""
      title={summaryTimes(issue)}
    >
      {parts.map((part, i) => (
        <Fragment key={part.key}>
          {i > 0 && <Sep />}
          <Part part={part.key}>{part.text}</Part>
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
