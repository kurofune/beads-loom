import { describe, expect, it } from 'vitest'
import { agentPrompt } from './agent-prompt'

describe('agentPrompt', () => {
  it('names the bead, its project, its state, what it waits on and how to read it', () => {
    const text = agentPrompt(
      { name: 'loom', workdir: '/Users/me/Projects/loom' },
      {
        id: 'loom-58dt',
        title: 'Copy for agent',
        type: 'feature',
        priority: 2,
        status: 'in_progress',
        waitsOn: [
          { id: 'loom-a', title: 'First' },
          { id: 'loom-b', title: 'Second' },
        ],
      },
    )
    expect(text).toBe(
      [
        'Bead loom-58dt in project loom: Copy for agent',
        'Feature · P2 · In progress',
        'Waits on: loom-a (First); loom-b (Second)',
        "Read it with: cd '/Users/me/Projects/loom' && bd show loom-58dt",
      ].join('\n'),
    )
  })

  it('leaves out what it does not know, and P0 is known', () => {
    expect(agentPrompt({ name: 'kas' }, { id: 'kas-1', title: 'Gate', priority: 0 })).toBe(
      ['Bead kas-1 in project kas: Gate', 'P0', 'Read it with: bd show kas-1'].join('\n'),
    )
    expect(agentPrompt({ name: 'kas', workdir: '' }, { id: 'kas-1', title: 'Gate', waitsOn: [] })).toBe(
      ['Bead kas-1 in project kas: Gate', 'Read it with: bd show kas-1'].join('\n'),
    )
  })

  it('quotes a workdir with a space or a quote so the command still runs', () => {
    expect(agentPrompt({ name: 'p', workdir: "/a b/it's" }, { id: 'p-1', title: 'T' })).toContain(
      `Read it with: cd '/a b/it'\\''s' && bd show p-1`,
    )
    expect(agentPrompt({ name: 'p', workdir: '~/code/p' }, { id: 'p-1', title: 'T' })).toContain(
      "Read it with: cd ~/'code/p' && bd show p-1",
    )
  })
})
