import clsx from 'clsx'
import { useEffect, useState, type CSSProperties, type MouseEvent } from 'react'
import { useProjects } from '@/api/hooks'
import { agentPrompt, type AgentBead } from '@/lib/agent-prompt'
import { useToast } from './Toast'

const COPIED_MS = 1400

export function CopyForAgentButton({
  project,
  bead,
  className,
  style,
  tabIndex,
}: {
  project: string
  bead: AgentBead
  className?: string
  style?: CSSProperties
  tabIndex?: number
}) {
  const toast = useToast()
  const projects = useProjects()
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), COPIED_MS)
    return () => window.clearTimeout(timer)
  }, [copied])
  const copy = async (event: MouseEvent) => {
    event.stopPropagation()
    const workdir = projects.data?.find((p) => p.name === project)?.workdir
    try {
      await navigator.clipboard.writeText(agentPrompt({ name: project, workdir }, bead))
      setCopied(true)
    } catch (error) {
      toast.error(`Could not copy ${bead.id} for an agent`, error)
    }
  }
  return (
    <button
      type="button"
      className={clsx('btn h-6 shrink-0 px-2 text-[11.5px] whitespace-nowrap', className)}
      style={style}
      tabIndex={tabIndex}
      aria-label={`Copy ${bead.id} for an agent`}
      title="Copy a prompt that hands this bead to an agent (y)"
      aria-live="polite"
      data-copy-agent=""
      data-copied={copied || undefined}
      onClick={(event) => void copy(event)}
    >
      {copied ? 'Copied' : 'Copy for agent'}
    </button>
  )
}

export function pressCopyForAgent(line: Element | null): void {
  const button =
    document.querySelector('[data-issue-sheet] [data-copy-agent]') ??
    line?.closest('li')?.querySelector(':scope > [data-copy-agent]')
  if (button instanceof HTMLElement) button.click()
}
