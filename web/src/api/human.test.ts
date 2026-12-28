import { describe, expect, it } from 'vitest'
import type { NowResponse } from './types'
import { withAnswer } from './human'

const now = {
  entries: [{ project: 'loom', issue: { id: 'loom-1' } }],
  needsYou: [
    { project: 'loom', issue: { id: 'loom-1' }, reasons: ['human', 'stale'] },
    { project: 'loom', issue: { id: 'loom-2' }, reasons: ['human', 'blocked'] },
    { project: 'other', issue: { id: 'loom-1' }, reasons: ['human'] },
  ],
  skipped: [],
} as unknown as NowResponse

const asks = (n: NowResponse) => n.needsYou.map((e) => `${e.project} ${e.issue.id} ${e.reasons.join('+')}`)

describe('withAnswer', () => {
  it('keeps a bead replied to in work, as the stale claim it still is', () => {
    const after = withAnswer(now, 'loom', 'loom-1', 'reply')
    expect(after.entries).toHaveLength(1)
    expect(asks(after)).toEqual(['loom loom-1 stale', 'loom loom-2 human+blocked', 'other loom-1 human'])
  })

  it('drops a blocked bead from what needs the owner once it is replied to', () => {
    expect(asks(withAnswer(now, 'loom', 'loom-2', 'reply'))).toEqual(['loom loom-1 human+stale', 'other loom-1 human'])
  })

  it('drops a dismissed bead from every list, in its own project only', () => {
    const after = withAnswer(now, 'loom', 'loom-1', 'dismiss')
    expect(after.entries).toHaveLength(0)
    expect(asks(after)).toEqual(['loom loom-2 human+blocked', 'other loom-1 human'])
  })
})
