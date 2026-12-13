/** Local workspace and storage doubles for deterministic project tests. */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AuditId, AuditRecord, ModelingProjectRecord, ProjectId } from '@modeling/dsh-modeling-protocol'

import { ModelingProjectService } from '../src/projects/project-service.ts'
import { ProjectVersionStore } from '../src/projects/version-store.ts'

/**
 * Creates a temporary project with observable domain writes.
 * @param retainRecentRuns - workflow history retained during test GC.
 * @returns bound project services and workspace cleanup.
 */
export async function projectFixture(retainRecentRuns = 20) {
  const root = await mkdtemp(join(tmpdir(), 'modeling-phase1-'))
  const projectRows = new Map<ProjectId, ModelingProjectRecord>()
  const auditRows = new Map<AuditId, AuditRecord>()
  const projects = new ModelingProjectService({
    get: key => projectRows.get(key),
    entries: () => projectRows.entries(),
    put(key, value) {
      projectRows.set(key, value)
      return Promise.resolve()
    },
  }, {
    get: key => auditRows.get(key),
    entries: () => auditRows.entries(),
    put(key, value) {
      auditRows.set(key, value)
      return Promise.resolve()
    },
  })
  const signal: AbortSignal = new AbortController().signal
  const project = await projects.resolveByWorkspace(root, signal)
  return {
    root: project.workspaceRoot, projectId: project.projectId, projects, auditRows, signal,
    versions: new ProjectVersionStore(projects, retainRecentRuns),
    cleanup: async () => {
      await projects.close()
      await rm(root, { recursive: true, force: true })
    },
  }
}
