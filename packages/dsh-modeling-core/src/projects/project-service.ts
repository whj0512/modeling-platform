/** Owns project and audit domain records and serializes changes to each workspace. */
import { createHash, randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { KvTable } from '@deepseek-ai/dsh-storage-domain'
import { auditIdSchema, projectIdSchema } from '@modeling/dsh-modeling-protocol'
import type { AuditRecord, GraphdbSyncRecord, GraphdbSyncStatus, ModelingProjectRecord, ProjectId } from '@modeling/dsh-modeling-protocol'

import { sameGraphdbRepoUrl } from './loopback-url.ts'
import { assertActivePath, pathKey, projectError, workspaceRootPath } from './path-safety.ts'
import { below } from './workspace-files.ts'

/** Bound storage operations with one write owner for each project. */
export class ModelingProjectService {
  private readonly pending = new Map<ProjectId, Promise<void>>()
  private readonly changes = new Map<ProjectId, Set<() => void>>()
  private readonly lifetime = new AbortController()

  /**
   * Binds this service to its two native storage tables.
   * @param projects - workspace records.
   * @param audit - append-only operation audit.
   */
  constructor(
    private readonly projects: Pick<KvTable<ProjectId, ModelingProjectRecord>, 'get' | 'put' | 'entries'>,
    private readonly audit: Pick<KvTable<AuditRecord['auditId'], AuditRecord>, 'get' | 'put' | 'entries'>,
  ) {}

  /**
   * Runs a project operation after prior mutations and combines request and service cancellation.
   * @param projectId - owning project.
   * @param signal - caller cancellation.
   * @param action - serialized operation.
   * @returns the completed result.
   */
  async run<T>(projectId: ProjectId, signal: AbortSignal, action: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const control = AbortSignal.any([signal, this.lifetime.signal])
    control.throwIfAborted()
    const previous = this.pending.get(projectId) ?? Promise.resolve()
    const result = previous.then(() => {
      control.throwIfAborted()
      return action(control)
    })
    const settled = result.then(() => {}, () => {})
    this.pending.set(projectId, settled)
    try {
      return await result
    } finally {
      if (this.pending.get(projectId) === settled) this.pending.delete(projectId)
    }
  }

  /**
   * Aborts and drains in-flight work before the storage effect closes.
   */
  async close(): Promise<void> {
    this.lifetime.abort()
    this.changes.clear()
    await Promise.all(this.pending.values())
  }

  /**
   * Resolves or initializes the unique project for a workspace root.
   * @param input - workspace root from the native file tree.
   * @param signal - caller cancellation.
   * @returns the durable project record.
   */
  async resolveByWorkspace(input: string, signal: AbortSignal): Promise<ModelingProjectRecord> {
    const workspaceRoot = workspaceRootPath(input)
    const key = pathKey(workspaceRoot)
    const existing = [...this.projects.entries()].find(([, project]) => pathKey(project.workspaceRoot) === key)?.[1]
    if (existing !== undefined) return existing
    const projectId = projectIdSchema.parse('project-' + createHash('sha256').update(key).digest('hex'))
    return this.run(projectId, signal, async () => {
      const project = this.projects.get(projectId)
      if (project !== undefined) return project
      const created: ModelingProjectRecord = {
        recordSchemaVersion: 1, projectId, workspaceRoot, activeBaselineId: null, baselines: [], readonlyBaselinePaths: [],
      }
      await this.save(created)
      return created
    })
  }

  /**
   * Retrieves the current record without opening or querying storage asynchronously.
   * @param projectId - project identity.
   * @returns the current persisted record.
   */
  get(projectId: ProjectId): ModelingProjectRecord {
    const project = this.projects.get(projectId)
    if (project === undefined) throw projectError('NOT_FOUND', 'Project is not registered', { projectId })
    return project
  }

  /**
   * Yields the in-memory protection index for every registered workspace.
   * @returns native workspace and protected path registrations.
   */
  protections() {
    return Array.from(this.projects.entries(), ([, project]) => ({
      projectId: project.projectId,
      root: project.workspaceRoot,
      metadata: join(project.workspaceRoot, '.modeling'),
      readonlyPaths: project.readonlyBaselinePaths.map(path => join(project.workspaceRoot, path)),
    }))
  }

  /**
   * Classifies one active path in the project's logical workspace index.
   * @param projectId - owning project.
   * @param path - project-relative path.
   * @returns original evidence, model and test artifacts, or ontology and inference outputs.
   */
  partitionOf(projectId: ProjectId, path: string): 'readonly-baseline' | 'model-artifacts' | 'ontology-artifacts' {
    assertActivePath(path)
    if (this.get(projectId).readonlyBaselinePaths.some(entry => below(entry, path))) return 'readonly-baseline'
    return below('output', path) ? 'ontology-artifacts' : 'model-artifacts'
  }

  /**
   * Persists project state within a serialized operation.
   * @param project - next immutable record.
   */
  async save(project: ModelingProjectRecord): Promise<void> {
    await this.projects.put(project.projectId, project)
    for (const listener of this.changes.get(project.projectId) ?? []) listener()
  }

  /**
   * Observes changes after a project record is committed.
   * @param projectId - project whose record can change.
   * @param listener - synchronous notification consumer.
   * @returns idempotent listener cleanup.
   */
  subscribe(projectId: ProjectId, listener: () => void): () => void {
    const listeners = this.changes.get(projectId) ?? new Set<() => void>()
    this.changes.set(projectId, listeners)
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
      if (listeners.size === 0 && this.changes.get(projectId) === listeners) this.changes.delete(projectId)
    }
  }

  /**
   * Persists the fingerprint returned by an already authorized upload.
   * @param projectId - owning project.
   * @param fingerprint - confirmed upload fingerprint.
   * @param signal - caller cancellation.
   */
  async recordGraphdbSync(projectId: ProjectId, fingerprint: GraphdbSyncRecord, signal: AbortSignal): Promise<void> {
    await this.run(projectId, signal, () => this.save({ ...this.get(projectId), graphdbSyncRecord: fingerprint }))
  }

  /**
   * Compares the configured destination and current local version without contacting GraphDB.
   * @param project - current workspace state.
   * @param ttlSha256 - current local TTL fingerprint.
   * @returns synchronization status.
   */
  getGraphdbSyncStatus(project: ModelingProjectRecord, ttlSha256: string | undefined): GraphdbSyncStatus {
    const syncRecord = project.graphdbSyncRecord
    if (syncRecord === undefined) return { status: 'never-synced' }
    const destination = project.graphdbConfig ?? syncRecord
    const driftReasons: NonNullable<GraphdbSyncStatus['driftReasons']>[number][] = []
    if (syncRecord.snapshotId !== project.latestSnapshotId || syncRecord.ttlSha256 !== ttlSha256) driftReasons.push('local-model')
    if (!sameGraphdbRepoUrl(syncRecord.repoUrl, destination.repoUrl) || syncRecord.repoId !== destination.repoId) {
      driftReasons.push('destination')
    }
    return driftReasons.length === 0 ? { status: 'synced', syncRecord } : { status: 'stale', syncRecord, driftReasons }
  }

  /**
   * Appends a new audited outcome.
   * @param record - operation metadata and outcome.
   * @param identity - stable audit identifier for retried decisions.
   */
  async appendAudit(record: Omit<AuditRecord, 'recordSchemaVersion' | 'auditId' | 'timestamp'>, identity?: AuditRecord['auditId']): Promise<void> {
    const auditId = identity ?? auditIdSchema.parse('audit-' + randomBytes(16).toString('hex'))
    const existing = this.audit.get(auditId)
    if (existing !== undefined) {
      const { recordSchemaVersion: _schema, auditId: _id, timestamp: _timestamp, ...previous } = existing
      if (!isDeepStrictEqual(previous, record)) throw projectError('CONFLICT', 'A different decision was already recorded')
      return
    }
    await this.audit.put(auditId, { ...record, auditId, recordSchemaVersion: 1, timestamp: new Date().toISOString() })
  }

  /**
   * Lists the most recent audit records for one workspace.
   * @param projectId - project identity.
   * @param limit - optional maximum result count.
   * @param offset - number of earlier rows to skip.
   * @returns recent immutable records.
   */
  listAuditRecords(projectId: ProjectId, limit?: number, offset = 0): readonly AuditRecord[] {
    this.get(projectId)
    return Array.from(this.audit.entries(), ([, record]) => record).filter(record => record.projectId === projectId)
      .sort((left, right) => right.timestamp.localeCompare(left.timestamp)).slice(offset, limit === undefined ? undefined : offset + limit)
  }
}
