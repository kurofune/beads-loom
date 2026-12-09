import type { Memory } from '@/api/types'

/**
 * The memories a filter keeps: every whitespace-separated term, ignoring case,
 * appears in the key or in the content. A blank filter keeps them all.
 */
export function filterMemories(memories: readonly Memory[], filter: string): Memory[] {
  const terms = filter.toLowerCase().split(/\s+/).filter(Boolean)
  if (terms.length === 0) return [...memories]
  return memories.filter((memory) => {
    const key = memory.key.toLowerCase()
    const content = memory.content.toLowerCase()
    return terms.every((term) => key.includes(term) || content.includes(term))
  })
}

/** "1 memory", "12 memories", or "3 of 12 memories" while a filter hides some. */
export function memoryTotal(shown: number, total: number): string {
  const noun = total === 1 ? 'memory' : 'memories'
  return shown === total ? `${total} ${noun}` : `${shown} of ${total} ${noun}`
}
