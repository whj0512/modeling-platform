/** Maps the project protocol surface to workspace and version services. */
import type { ModelingRpcRequest, ModelingProjectRecord, ProjectId } from '@modeling/dsh-modeling-protocol'

import type { ModelingProjectService } from '../projects/project-service.ts'
import type { ProjectVersionStore } from '../projects/version-store.ts'
import type { ModelingHostTransport } from './rpc-bridge.ts'

/**
 * Registers owner-only project RPC routes through the Host transport.
 * @param transport - authenticated unary registrar.
 * @param projects - workspace and audit service.
 * @param versions - snapshot, baseline and rollback service.
 * @param defaults - Host defaults for projects without explicit settings.
 * @param assertProjectIdle - rejects whole-workspace mutations while any workflow is active.
 */
export function registerProjectRoutes(
  transport: ModelingHostTransport,
  projects: ModelingProjectService,
  versions: ProjectVersionStore,
  defaults: { readonly maxConcurrency: number; readonly defaultGraphdb: NonNullable<ModelingProjectRecord['graphdbConfig']> },
  assertProjectIdle?: (projectId: ProjectId) => void,
): void {
  transport.register('modeling.projects.resolveByWorkspace', ({ workspaceRoot }, { signal }) =>
    projects.resolveByWorkspace(workspaceRoot, signal))
  transport.register('modeling.projects.registerReadonlyBaseline', ({ projectId, baselineId, paths, sourcePaths }, { signal }) => {
    assertProjectIdle?.(projectId)
    return versions.archiveBaseline(projectId, baselineId, paths, signal, sourcePaths)
  })
  transport.register('modeling.projects.switchBaseline', (request, { signal }) => {
    assertProjectIdle?.(request.projectId)
    return versions.switchBaseline(request, signal)
  })
  transport.register('modeling.projects.listBaselines', ({ projectId }) => Promise.resolve(projects.get(projectId).baselines))
  transport.register('modeling.projects.listSnapshots', ({ projectId, featureDir }, { signal }) =>
    versions.listSnapshots(projectId, featureDir, signal))
  transport.register('modeling.projects.createSnapshot', ({ projectId, trigger, scope }, { signal }) =>
    versions.createSnapshot(projectId, trigger, scope, signal))
  transport.register('modeling.projects.diffSnapshots', (request, { signal }) => versions.diffSnapshots(request, signal))
  transport.register('modeling.projects.rollbackSnapshot', (request, { signal }) => {
    assertProjectIdle?.(request.projectId)
    return versions.rollbackSnapshot(request, signal)
  })
  transport.register('modeling.projects.getGraphdbSyncStatus', ({ projectId }, { signal }) => versions.graphdbSyncStatus(projectId, signal))
  transport.register('modeling.projects.getSettings', ({ projectId }) => {
    const project = projects.get(projectId)
    return Promise.resolve({
      graphdbConfig: project.graphdbConfig ?? defaults.defaultGraphdb,
      maxConcurrency: project.maxConcurrency ?? defaults.maxConcurrency,
    })
  })
  transport.register('modeling.projects.updateConcurrency', (request, { signal }) => updateConcurrency(projects, request, signal))
  transport.register('modeling.projects.updateGraphdbConfig', ({ projectId, graphdbConfig }, { signal }) =>
    projects.run(projectId, signal, async () => {
      const next = { ...projects.get(projectId), graphdbConfig }
      await projects.save(next)
      return next
    }))
  transport.register('modeling.projects.listAuditRecords', ({ projectId, limit, offset }) =>
    Promise.resolve(projects.listAuditRecords(projectId, limit, offset)))
}

/**
 * Serializes the project limit with snapshot and configuration writes.
 * @param projects - project registry.
 * @param request - validated admission limit.
 * @param signal - request cancellation.
 * @returns committed project settings.
 */
export function updateConcurrency(
  projects: ModelingProjectService, { projectId, maxConcurrency }: ModelingRpcRequest<'modeling.projects.updateConcurrency'>, signal: AbortSignal,
) {
  return projects.run(projectId, signal, async () => {
    const next = { ...projects.get(projectId), maxConcurrency }
    await projects.save(next)
    return next
  })
}
