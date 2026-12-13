/** Workspace snapshots and debounced active-file and project-record subscriptions. */
import { watch } from 'node:fs'
import { assertNever } from '@modeling/dsh-modeling-protocol'
import type { ModelingResourceAddress, ModelingResourcePayload, ModelingRpcRequest, ProjectId, WorkspaceWorkbenchSnapshot } from '@modeling/dsh-modeling-protocol'
import type { GraphdbG6Service } from '../ontology-graph/graphdb-g6-service.ts'
import { projectError } from '../projects/path-safety.ts'
import type { ModelingProjectService } from '../projects/project-service.ts'
import type { ProjectVersionStore } from '../projects/version-store.ts'
import { compareArtifacts } from './artifact-diff.ts'
import { isWorkbenchExcluded, scanFeatures } from './workspace-index.ts'

/** Resource variants produced by the workspace aggregator. */
export type ArtifactAddress = Extract<ModelingResourceAddress, { kind: 'workbench' | 'graph' | 'diff' }>
interface WorkspaceWatcher {
  close(): void
  on(event: 'error', listener: (error: Error) => void): void
}
type WatchWorkspace = (root: string, change: (type: string, file: string | null) => void) => WorkspaceWatcher

function workspaceChange(event: string, file: string | null): boolean {
  if (file === null) return true
  const path = file.replaceAll('\\', '/')
  if (/\.ttl$/i.test(path)) return true
  if (isWorkbenchExcluded(path)) return false
  return event === 'rename' || /\.(dsl|json|md)$/i.test(path)
}

/** Owns read models derived from workspace artifacts and GraphDB sync state. */
export class ModelingArtifactAggregator {
  /**
   * Binds authoritative project, version and graph data sources.
   * @param projects - project registry and changes after committed records.
   * @param versions - immutable version loader.
   * @param graph - graph status that applies the upload gate.
   * @param fileWatch - injectable recursive watcher.
   */
  constructor(
    private readonly projects: ModelingProjectService,
    private readonly versions: ProjectVersionStore,
    private readonly graph: GraphdbG6Service,
    private readonly fileWatch: WatchWorkspace = (root, change) => watch(root, { recursive: true }, change),
  ) {}

  /**
   * Aggregates the current workspace's feature requirements and DSL metadata.
   * @param projectId - registered project.
   * @param signal - scan cancellation.
   * @returns the current workspace and synchronization summary.
   */
  async workbench(projectId: ProjectId, signal: AbortSignal): Promise<WorkspaceWorkbenchSnapshot> {
    const [index, { syncStatus }] = await Promise.all([
      scanFeatures(this.projects.get(projectId), signal), this.graph.status(projectId, signal),
    ])
    const { features } = index
    const requirements = features.flatMap(feature => feature.requirements)
    const countStatus = (status: 'covered' | 'partial' | 'missing') => requirements.filter(item => item.coverage?.status === status).length
    return {
      projectId, ...index, graphdbSyncStatus: syncStatus,
      summary: {
        featureCount: features.length, requirementCount: requirements.length,
        testableCount: requirements.filter(item => item.testability === 'testable').length,
        coveredCount: countStatus('covered'), partialCount: countStatus('partial'), missingCount: countStatus('missing'),
        dslFileCount: features.reduce((sum, feature) => sum + feature.dslFiles.length, 0),
      },
    }
  }

  /**
   * Reports the graph's synchronization state and feature jump targets.
   * @param projectId - registered project.
   * @param signal - scan cancellation.
   * @returns the graph resource snapshot.
   */
  async graphSnapshot(projectId: ProjectId, signal: AbortSignal) {
    const [index, status] = await Promise.all([
      scanFeatures(this.projects.get(projectId), signal), this.graph.status(projectId, signal),
    ])
    return {
      projectId, ...status, features: index.features.map(({ featureDir, name, source }) => ({
        featureDir, name, ...(source === undefined ? {} : { source }),
      })),
    }
  }

  /**
   * Compares versioned or current workspace artifacts under the project queue.
   * @param request - comparison selection.
   * @param signal - comparison cancellation.
   * @returns text or chunk differences.
   */
  diff(request: ModelingRpcRequest<'modeling.artifacts.getDiffSnapshot'>, signal: AbortSignal) {
    return this.projects.run(request.projectId, signal, control =>
      compareArtifacts(this.projects.get(request.projectId), this.versions, request, control))
  }

  private snapshot(address: ArtifactAddress, signal: AbortSignal): Promise<ModelingResourcePayload> {
    switch (address.kind) {
      case 'workbench': return this.workbench(address.projectId, signal)
      case 'graph': return this.graphSnapshot(address.projectId, signal)
      case 'diff': return this.diff(address, signal)
      default: return assertNever(address)
    }
  }

  /**
   * Produces an immediate snapshot and refreshes it after a quiet period.
   * @param address - project resource address.
   * @param emit - callback for changed snapshots.
   * @param signal - caller and plugin lifetime cancellation.
   */
  async stream(address: ArtifactAddress, emit: (value: ModelingResourcePayload) => void, signal: AbortSignal): Promise<void> {
    if (signal.aborted) return
    const root = this.projects.get(address.projectId).workspaceRoot
    let timer: ReturnType<typeof setTimeout> | undefined
    let wake: (() => void) | undefined
    let dirty = true
    const state = { failed: false }
    let previous: string | undefined
    let watcher: WorkspaceWatcher | undefined
    const change = () => {
      if (signal.aborted) return
      clearTimeout(timer)
      timer = setTimeout(() => {
        dirty = true
        wake?.()
      }, 300)
    }
    const unsubscribe = this.projects.subscribe(address.projectId, change)
    const abort = () => {
      clearTimeout(timer)
      const active = watcher
      watcher = undefined
      active?.close()
      wake?.()
    }
    signal.addEventListener('abort', abort, { once: true })
    try {
      watcher = this.fileWatch(root, (type, file) => {
        if (address.kind === 'workbench' && file && /\.dsl$/i.test(file)) previous = undefined
        if (workspaceChange(type, file)) change()
      })
      watcher.on('error', () => {
        state.failed = true
        wake?.()
      })
      while (!signal.aborted) {
        if (state.failed) throw projectError('INTERNAL', 'The workspace file watcher stopped')
        if (!dirty) {
          await new Promise<void>((resolve) => { wake = resolve })
          wake = undefined
          continue
        }
        dirty = false
        const value = await this.snapshot(address, signal)
        signal.throwIfAborted()
        const fingerprint = JSON.stringify(value)
        if (fingerprint !== previous) {
          previous = fingerprint
          emit(value)
        }
      }
    } finally {
      signal.removeEventListener('abort', abort)
      abort()
      unsubscribe()
    }
  }
}
