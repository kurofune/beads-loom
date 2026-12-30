import type { IntegrationState, Project } from '@/api/types'

export const DJINN: Record<string, IntegrationState> = {
  djinn: { capabilities: ['stages'] },
}

export function testProject(name: string, integrations: Record<string, IntegrationState> = {}): Project {
  return {
    name,
    db: name,
    workdir: `/work/${name}`,
    source: 'config',
    reachable: true,
    reason: '',
    writable: true,
    writeReason: '',
    integrations,
    health: { ready: 1, inProgress: 0, blocked: 0, open: 1, notClosed: 1, total: 1 },
  }
}
