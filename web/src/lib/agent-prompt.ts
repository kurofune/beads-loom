import type { IssueStatus, IssueType, Priority } from '@/api/types'
import { priorityLabel, statusLabel } from './beads'

/** What a list or the sheet knows of a bead when it is handed to an agent;
 *  a field it does not know is left out of the prompt. */
export interface AgentBead {
  id: string
  title: string
  status?: IssueStatus
  priority?: Priority | null
  type?: IssueType | null
  waitsOn?: readonly { id: string; title: string }[]
}

const quote = (text: string) => `'${text.replace(/'/g, `'\\''`)}'`

/** A path as a shell word: quoted, with a leading ~/ left outside the quotes so it still expands. */
const shellPath = (path: string) => (path.startsWith('~/') ? `~/${quote(path.slice(2))}` : quote(path))

const capitalize = (word: string) => word.charAt(0).toUpperCase() + word.slice(1)

/**
 * The text Copy for agent puts on the clipboard: which bead, in which
 * project, what state it is in, what it waits on, and the command that reads
 * the rest. The owner pastes it into the agent and writes the ask after it.
 */
export function agentPrompt(project: { name: string; workdir?: string }, bead: AgentBead): string {
  const facts = [
    bead.type ? capitalize(bead.type) : null,
    bead.priority != null ? priorityLabel(bead.priority) : null,
    bead.status ? statusLabel(bead.status) : null,
  ].filter((fact): fact is string => fact !== null)
  const read = project.workdir ? `cd ${shellPath(project.workdir)} && bd show ${bead.id}` : `bd show ${bead.id}`
  return [
    `Bead ${bead.id} in project ${project.name}: ${bead.title}`,
    facts.length > 0 ? facts.join(' · ') : null,
    bead.waitsOn?.length ? `Waits on: ${bead.waitsOn.map((b) => `${b.id} (${b.title})`).join('; ')}` : null,
    `Read it with: ${read}`,
  ]
    .filter((line): line is string => line !== null)
    .join('\n')
}
