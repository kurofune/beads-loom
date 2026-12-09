import { beforeEach, describe, expect, it } from 'vitest'
import { lastIssuesView, rememberIssuesView } from './views'

describe('the remembered Issues view', () => {
  beforeEach(() => localStorage.clear())

  it('is the list until a view is remembered', () => {
    expect(lastIssuesView('alpha')).toBe('backlog')
  })

  it('is the view last remembered in that project, and only that project', () => {
    rememberIssuesView('alpha', 'board')
    expect(lastIssuesView('alpha')).toBe('board')
    expect(lastIssuesView('beta')).toBe('backlog')
    rememberIssuesView('alpha', 'backlog')
    expect(lastIssuesView('alpha')).toBe('backlog')
  })

  it('falls back to the list on a stored value it does not know', () => {
    localStorage.setItem('loom.issuesView.alpha', 'graph')
    expect(lastIssuesView('alpha')).toBe('backlog')
  })
})
