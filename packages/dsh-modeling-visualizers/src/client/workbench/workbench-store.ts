/** Workspace launch intent is local to one plugin lifetime. All selections use project-relative identities. */
import type { SessionStandardProps } from '@deepseek-ai/dsh-client-ui-slots'
import type { G6Node, GraphdbSyncStatus, TemplateCompileDraft, WorkbenchFeature } from '@modeling/dsh-modeling-protocol'

/** Session row or document that requested navigation. */
export interface WorkbenchTarget {
  readonly root: string
  readonly sessionId: SessionStandardProps['sessionId']
  readonly path?: string
}

/** Local selection, resilient to replacement of the SSE snapshot. */
export interface WorkbenchSelection {
  readonly dir: string | null
  readonly id?: string
  readonly path?: string
  readonly anchor?: string
}

/** Slot-local external store shared by the navigation rows and main page. */
export class WorkbenchStore {
  private target: WorkbenchTarget | null = null
  private readonly listeners = new Set<() => void>()

  /** @returns pending navigation or the active Session default. */
  readonly get = () => this.target

  /** @param listener - React invalidation. @returns listener disposal. */
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /** @param target - explicit launch or reset on panel exit. */
  readonly set = (target: WorkbenchTarget | null) => {
    this.target = target
    for (const listener of this.listeners) listener()
  }
}

/** @param features - current workspace. @param node - GraphDB provenance. @returns an unambiguous requirement or feature. */
export function locateRequirement(features: readonly WorkbenchFeature[], node: G6Node): WorkbenchSelection | undefined {
  const { sourcePath, identifier, name, label } = node.data
  const keys = new Set([identifier, name, label].filter(Boolean))
  const byPath = features.filter(feature => sourcePath && feature.source?.path === sourcePath)
  const pool = byPath.length ? byPath : features
  const matches = pool.flatMap(feature => feature.requirements
    .filter(item => keys.has(item.requirement_id) || keys.has(item.source_text))
    .map(item => ({ dir: feature.featureDir, id: item.requirement_id })))
  if (matches.length === 1) return matches[0]
  const candidates = byPath.length ? byPath : pool.filter(f => keys.has(f.name) || (f.featureId && keys.has(f.featureId)))
  const feature = candidates[0]
  if (!feature || candidates.length !== 1) return undefined
  const exact = matches.filter(item => item.dir === feature.featureDir)
  return exact.length === 1 ? exact[0] : { dir: feature.featureDir }
}

/**
 * Prefer checking the originating document. A read-only query keeps the confirmed repository during drift.
 * @param features - currently projected feature directories.
 * @param sync - last confirmed repository for this project.
 * @param source - selected node or the originating node of an edge.
 * @returns manual template and editable slots without any authorization.
 */
export function relationshipDraft(features: readonly WorkbenchFeature[], sync: GraphdbSyncStatus, source?: G6Node): {
  readonly template: string
  readonly slots: TemplateCompileDraft['slots']
} {
  const target = source && locateRequirement(features, source)
  const feature = target && features.find(item => item.featureDir === target.dir)
  const path = feature?.source?.path
  if (path && /\.md$/i.test(path)) return { template: 'model-check-relations', slots: { featureMdPath: path } }
  const record = sync.syncRecord
  return {
    template: 'model-relations-query', slots: {
      featureName: feature?.name ?? source?.data.name ?? source?.data.label ?? '',
      ...(record ? { repoUrl: record.repoUrl, repoId: record.repoId } : {}),
    },
  }
}
