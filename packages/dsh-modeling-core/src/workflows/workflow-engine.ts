/** Dispatches nested workflows and stores their resumable Root Session checkpoints. */
import { randomBytes } from 'node:crypto'
import { isAbsolute, posix, relative } from 'node:path'
import type { KvTable } from '@deepseek-ai/dsh-storage-domain'
import { assertNever, relativePathSchema, runIdSchema } from '@modeling/dsh-modeling-protocol'
import type {
  GraphdbOperation, HitlScope, ModelingProjectRecord, ModelingRpcRequest, PendingHitl, RunId, RunWorkflowToolInput,
  SessionPendingHitl, WorkflowDefinition, WorkflowEdge, WorkflowNode, WorkflowReference, WorkflowRunCheckpoint,
  WorkflowRunSummary, WorkflowStage,
} from '@modeling/dsh-modeling-protocol'

import { managedPath, projectError } from '../projects/path-safety.ts'
import type { ModelingProjectService } from '../projects/project-service.ts'
import { below } from '../projects/workspace-files.ts'
import { ConcurrencyPool } from './concurrency-pool.ts'
import { evaluateGate } from './gate-evaluator.ts'
import type { GateEvaluation } from './gate-evaluator.ts'
import type { ModelingHitlAuthorization } from './hitl-auth.ts'
import { orderWorkflow, privilegedOperations } from './workflow-service.ts'
import type { ModelingWorkflowService } from './workflow-service.ts'

type Checkpoint = WorkflowRunCheckpoint
type NodeOf<K extends WorkflowNode['kind']> = Extract<WorkflowNode, { kind: K }>
type Values = Checkpoint['rootArgs']
type Status = Checkpoint['status']
type Turn = Checkpoint['dialogueTurns'][number]
type Scope = Extract<HitlScope, { kind: 'graphdb-auth' }>['scope']
type RunTable = Pick<KvTable<RunId, Checkpoint>, 'get' | 'put' | 'entries'>
type Resolve = ModelingRpcRequest<'modeling.workflows.resolveHitl'>
type Retry = ModelingRpcRequest<'modeling.workflows.retryBatchItem'>
type StageResult = Pick<WorkflowStage, 'status' | 'details'>
type BatchInput = { readonly key: string; readonly values: Values }
type BatchItem = NonNullable<WorkflowStage['batchItems']>[string]

/** Information shared by trusted skill, filesystem and snapshot adapters. */
export interface WorkflowStageContext {
  readonly run: Checkpoint
  readonly project: ModelingProjectRecord
  readonly stagePath: string
  readonly values: Values
  readonly signal: AbortSignal
}

/** Observed Skill outcomes used by gate rules and transcript cards. */
export interface WorkflowSkillResult {
  readonly summary: string
  readonly artifactPaths: readonly string[]
  readonly childSessionId?: string
  readonly exitCode?: number
  readonly bindings?: Values
}

/** Native Harness and workspace operations at the edge of the state machine. */
export interface WorkflowRuntime {
  readonly executeSkill: (
    node: NodeOf<'skill'>, context: WorkflowStageContext, onChild: (childId: string) => Promise<void>,
  ) => Promise<WorkflowSkillResult>
  readonly challenge: (childSessionId: string, message: string, context: WorkflowStageContext) => Promise<WorkflowSkillResult>
  readonly batchItems: (binding: string, context: WorkflowStageContext) => Promise<readonly BatchInput[]>
  readonly merge: (items: readonly Values[], context: WorkflowStageContext) => Promise<void>
  readonly lockItemization: (context: WorkflowStageContext) => Promise<readonly string[]>
  readonly snapshot: (trigger: NonNullable<NodeOf<'skill'>['snapshotAfter']>, context: WorkflowStageContext) => Promise<string | void>
  readonly graphdbScope: (context: WorkflowStageContext) => Pick<Scope, 'repoUrl' | 'repoId'>
  readonly graphdb: (
    operation: GraphdbOperation, scope: Scope, token: string, context: WorkflowStageContext,
  ) => Promise<WorkflowSkillResult>
  readonly hostSlots: (sessionId: string) => number
}

/** Execution limits independent of the selected workflows. */
export interface WorkflowEngineConfig {
  readonly maxConcurrency: number
  readonly maxRetries: number
}

class Suspension extends Error {}

/** Mutual-exclusion scope acquired by a workflow run inside its project. */
export type WorkflowLockScope =
  | { readonly kind: 'project-exclusive' }
  | { readonly kind: 'feature-scoped'; readonly featureDir: string }

interface ActiveRun {
  readonly id: RunId
  readonly controller: AbortController
  readonly tokens: Map<GraphdbOperation, { readonly token: string; readonly scope: Scope }>
  task?: Promise<Checkpoint>
  writes: Promise<void>
}

const terminal = new Set<Status>(['succeeded', 'failed', 'blocked', 'cancelled'])
const pathInputs = new Set(['source', 'mineruMd', 'sourceDoc', 'featureMdPath', 'featureDir', 'ttlPath', 'chunksJson', 'relationsJson', 'outputTtlPath'])
const executionInputs = new Set(['exitCode', 'childSessionId', '__proto__', 'constructor', 'prototype'])
const projectWideSkills = new Set([
  'requirement-chunk-segment', 'requirement-chunk-extract', 'requirement-itemizer',
  'dsl-to-ttl', 'graphdb-upload', 'relation-inference', 'relations-query', 'requirement-to-ontology',
])
const statusOf = (details: Values | undefined, key: string) => Object.hasOwn(details ?? {}, key) ? details?.[key] : undefined

function featureScopeDirectory(values: Values): string | undefined {
  if (typeof values.featureDir === 'string' && values.featureDir !== '.') {
    return relativePathSchema.safeParse(values.featureDir).data
  }
  if (typeof values.featureMdPath !== 'string') return undefined
  const parsed = relativePathSchema.safeParse(values.featureMdPath).data
  if (parsed === undefined) return undefined
  const directory = posix.dirname(parsed)
  return directory === '.' ? undefined : relativePathSchema.safeParse(directory).data
}

function isProjectExclusiveGraph(
  definition: WorkflowDefinition,
  resolveReference: (reference: WorkflowReference) => WorkflowDefinition,
  visited = new Set<string>(),
): boolean {
  const key = definition.workflowId + '@' + definition.version
  if (visited.has(key)) return false
  visited.add(key)
  if (definition.edges.some(edge => Object.hasOwn(edge.bindings ?? {}, 'featureDir')
    || Object.hasOwn(edge.bindings ?? {}, 'featureMdPath'))) return true
  for (const node of definition.nodes) {
    if (node.kind === 'foreach') return true
    if (node.kind === 'hitl' && (node.lockItemization === true || node.request.kind === 'graphdb-auth')) return true
    if (node.kind === 'skill' && (node.lockItemization === true || privilegedOperations.has(node.skillName) || projectWideSkills.has(node.skillName))) {
      return true
    }
    if (node.kind === 'subworkflow' && isProjectExclusiveGraph(resolveReference(node.reference), resolveReference, visited)) return true
  }
  return false
}

function resolveLockScope(
  definition: WorkflowDefinition,
  rootArgs: Values,
  resolveReference: (reference: WorkflowReference) => WorkflowDefinition,
): WorkflowLockScope {
  if (isProjectExclusiveGraph(definition, resolveReference)) return { kind: 'project-exclusive' }
  const featureDir = featureScopeDirectory(rootArgs)
  return featureDir === undefined ? { kind: 'project-exclusive' } : { kind: 'feature-scoped', featureDir }
}

function scopesConflict(left: WorkflowLockScope, right: WorkflowLockScope): boolean {
  if (left.kind === 'project-exclusive' || right.kind === 'project-exclusive') return true
  return below(left.featureDir, right.featureDir) || below(right.featureDir, left.featureDir)
}

function normalizePaths(root: string, input: Values): Values {
  return Object.fromEntries(Object.entries(input).filter(([key]) => !executionInputs.has(key)).map(([key, value]) => {
    if (!pathInputs.has(key) || typeof value !== 'string' || key === 'featureDir' && value === '.') return [key, value]
    const path = (isAbsolute(value) ? relative(root, value) : value).replaceAll('\\', '/')
    managedPath(root, path)
    return [key, path]
  }))
}

function copyCheckpoint(value: Checkpoint, change: Partial<Checkpoint>): Checkpoint {
  const { pendingHitl: _pending, ...plain } = { ...value, ...change }
  if (plain.status !== 'awaiting-hitl') return plain
  const pendingHitl = change.pendingHitl ?? value.pendingHitl
  if (pendingHitl === undefined) throw projectError('INVALID_WORKFLOW', 'Suspended workflow is missing its human decision')
  return { ...plain, pendingHitl }
}

function eligible(edge: WorkflowEdge, stage: WorkflowStage | undefined): boolean {
  if (stage === undefined) return false
  const route = stage.details?.route
  switch (edge.condition) {
    case undefined: return stage.status === 'succeeded' && route !== 'reject'
    case 'pass':
    case 'passed': return stage.status === 'succeeded' && route !== 'reject'
    case 'block':
    case 'blocked': return stage.status === 'blocked'
    case 'loop': return stage.status === 'blocked'
    case 'approve': return route === 'approve'
    case 'reject': return route === 'reject'
    default: return assertNever(edge.condition)
  }
}

function chooseStatus(stages: readonly Status[]): Status {
  if (stages.includes('failed')) return 'failed'
  if (stages.includes('blocked')) return 'blocked'
  if (stages.includes('cancelled')) return 'cancelled'
  return 'succeeded'
}

/**
 * Projects compact, self-contained fallback data for the standard Tool result.
 * @param run - latest durable checkpoint.
 * @returns frozen transcript data.
 */
export function summarizeWorkflowRun(run: Checkpoint): WorkflowRunSummary {
  const batch = Object.values(run.stages).flatMap(stage => Object.values(stage.batchItems ?? {}))
  return {
    runId: run.runId, workflowName: run.workflowName ?? run.workflowId, workflowVersion: run.workflowVersion, outcome: run.status,
    stageSummary: Object.entries(run.stages).map(([stagePath, stage]) => ({ stagePath, status: stage.status })),
    gateSummary: run.gateResults.map(({ stagePath, passed }) => ({ stagePath, passed })),
    deliverables: run.deliverables,
    ...(batch.length === 0 ? {} : { batchStats: {
      total: batch.length, succeeded: batch.filter(item => item.status === 'succeeded').length,
      failed: batch.filter(item => item.status === 'failed' || item.status === 'blocked').length,
    } }),
  }
}

/** Host-owned dispatcher with serialized writes for every running checkpoint. */
export class ModelingWorkflowEngine {
  private readonly active = new Map<RunId, ActiveRun>()
  private readonly listeners = new Set<() => void>()
  private readonly decisions = new Set<RunId>()
  private readonly starting = new Set<string>()
  private readonly admitting = new Map<RunId, { readonly projectId: Checkpoint['projectId']; readonly scope: WorkflowLockScope }>()
  private readonly pool: ConcurrencyPool
  private closing = false

  /**
   * Connects the engine to its catalog, durable run table and native runtime.
   * @param runs - native run storage.
   * @param catalog - immutable version resolver and validator.
   * @param projects - workspace identity and audit service.
   * @param authorization - single-use grants.
   * @param runtime - native modeling operations.
   * @param config - retry and concurrency limits.
   */
  constructor(
    private readonly runs: RunTable,
    private readonly catalog: ModelingWorkflowService,
    private readonly projects: Pick<ModelingProjectService, 'get' | 'resolveByWorkspace' | 'appendAudit'>,
    private readonly authorization: ModelingHitlAuthorization,
    private readonly runtime: WorkflowRuntime,
    private readonly config: WorkflowEngineConfig,
  ) {
    this.pool = new ConcurrencyPool(
      id => this.projects.get(id).maxConcurrency ?? this.config.maxConcurrency,
      sessionId => this.runtime.hostSlots(sessionId),
    )
  }

  /**
   * Recovers suspended runs from storage and closes interrupted writes visibly.
   */
  async restore(): Promise<void> {
    for (const [, checkpoint] of this.runs.entries()) {
      if (checkpoint.status === 'running' || checkpoint.status === 'pending') {
        await this.runs.put(checkpoint.runId, copyCheckpoint(checkpoint, { status: 'failed' }))
      }
    }
  }

  /**
   * Fetches one durable checkpoint including cold transcript data.
   * @param id - workflow invocation identity.
   * @returns current record.
   */
  get(id: RunId): Checkpoint {
    const run = this.runs.get(id)
    if (run === undefined) throw projectError('NOT_FOUND', 'Workflow run does not exist', { runId: id })
    return run
  }

  /**
   * Resolves the actual invocation identity from the standard Tool call.
   * @param sessionId - exact Root Session.
   * @param callId - native Tool call id.
   * @returns the corresponding run when the Host has started it.
   */
  find(sessionId: string, callId: string): Checkpoint | null {
    return Array.from(this.runs.entries(), ([, run]) => run)
      .find(run => run.sessionId === sessionId && run.parentToolCallId === callId) ?? null
  }

  /**
   * Returns the pending decisions in a Root Session, including after restart.
   * @param sessionId - composer scope.
   * @returns ordered decision requests.
   */
  pending(sessionId: string): readonly SessionPendingHitl[] {
    return Array.from(this.runs.entries(), ([runId, run]) => ({ runId, run }))
      .flatMap(({ runId, run }) => run.sessionId === sessionId && run.pendingHitl !== undefined
        ? [{ runId, request: run.pendingHitl }] : [])
      .sort((a, b) => a.request.createdAt.localeCompare(b.request.createdAt))
  }

  /**
   * Watches committed checkpoint writes.
   * @param listener - snapshot notification.
   * @returns subscriber disposer.
   */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /**
   * Rechecks the shared FIFO queue after native children release or occupy Host capacity.
   */
  refreshCapacity(): void {
    this.pool.refresh()
  }

  /**
   * Rejects destructive project-level workspace operations while any workflow is active.
   * @param projectId - target project.
   */
  assertProjectIdle(projectId: Checkpoint['projectId']): void {
    this.assertScopeFree(projectId, { kind: 'project-exclusive' })
  }

  /**
   * Starts or rejoins a native root Tool invocation until settlement.
   * @param input - validated Tool input.
   * @param sessionId - Root Session owning the invocation.
   * @param callId - parent Tool call identity.
   * @param signal - the native Tool's cancellation.
   * @returns terminal checkpoint, or a persisted suspended checkpoint on shutdown.
   */
  async startRun(input: RunWorkflowToolInput, sessionId: string, callId: string, signal: AbortSignal): Promise<Checkpoint> {
    signal.throwIfAborted()
    const existing = this.find(sessionId, callId)
    if (existing !== null) return this.wait(existing.runId, signal)
    const invocation = JSON.stringify([sessionId, callId])
    if (this.starting.has(invocation)) throw projectError('CONFLICT', 'Workflow Tool invocation is already being admitted')
    this.starting.add(invocation)
    let id: RunId
    try {
      const project = await this.projects.resolveByWorkspace(input.workspaceRoot, signal)
      const root = this.catalog.resolve(input.version === undefined ? { kind: 'follow-latest', workflowId: input.workflowId }
        : { kind: 'pinned', workflowId: input.workflowId, version: input.version })
      const versions: Record<string, string> = {}
      this.catalog.assertValid(root, (reference) => {
        const child = this.catalog.resolve(reference)
        versions[this.referenceKey(reference)] = child.version
        return child
      })
      const rootArgs = normalizePaths(project.workspaceRoot, input.input ?? {})
      const scope = resolveLockScope(root, rootArgs, (reference) => {
        const pinned = versions[this.referenceKey(reference)]
        return pinned === undefined ? this.catalog.resolve(reference) : this.catalog.getVersion(reference.workflowId, pinned)
      })
      id = runIdSchema.parse('run-' + randomBytes(16).toString('hex'))
      const run: Checkpoint = {
        recordSchemaVersion: 1, runId: id, sessionId, parentToolCallId: callId, projectId: project.projectId,
        workflowId: root.workflowId, workflowVersion: root.version, workflowName: root.label, status: 'pending',
        rootArgs, resolvedVersions: versions, stages: {}, dialogueTurns: [], gateResults: [], deliverables: [],
        updatedAt: new Date().toISOString(),
      }
      this.assertScopeFree(project.projectId, scope)
      this.admitting.set(id, { projectId: project.projectId, scope })
      const state = this.state(run)
      try {
        await this.write(state, () => run, run)
        this.launch(state, project)
      } catch (error) {
        this.active.delete(id)
        throw error
      } finally {
        this.admitting.delete(id)
      }
    } finally {
      this.starting.delete(invocation)
    }
    return this.wait(id, signal)
  }

  /**
   * Records the decision before resuming the exact suspended node.
   * @param decision - validated decision with an optional exact scope echo.
   * @returns the checkpoint with the decision consumed.
   */
  async resolveHitl(decision: Resolve): Promise<Checkpoint> {
    const run = this.get(decision.runId)
    const pending = run.pendingHitl
    if (pending === undefined || pending.gateId !== decision.gateId || this.decisions.has(run.runId)) {
      throw projectError('CONFLICT', 'Human decision is no longer pending')
    }
    this.decisions.add(run.runId)
    const state = this.state(run)
    let audited = false
    try {
      await state.task
      const live = this.get(run.runId)
      if (live.pendingHitl?.gateId !== pending.gateId) throw projectError('CONFLICT', 'Human decision is no longer pending')
      const approvedScope = await this.authorization.record(live, decision)
      audited = true
      const route = decision.decision === 'approved' ? 'approve' : 'reject'
      if (approvedScope.kind === 'graphdb-auth' && route === 'approve') {
        for (const [operation, token] of this.authorization.issueScopeToken(run.runId, approvedScope.scope)) {
          state.tokens.set(operation, { token, scope: approvedScope.scope })
        }
      }
      const bindings = approvedScope.kind === 'graphdb-auth' && route === 'approve'
        ? { repoUrl: approvedScope.scope.repoUrl, repoId: approvedScope.scope.repoId }
        : undefined
      await this.write(state, (current) => {
        if (current.pendingHitl?.gateId !== pending.gateId) throw projectError('CONFLICT', 'Human decision is no longer pending')
        const stage = current.stages[pending.stagePath]
        return copyCheckpoint(current, { status: 'running', stages: {
          ...current.stages, [pending.stagePath]: {
            status: 'pending', attempts: stage?.attempts ?? 1,
            details: {
              route,
              ...(bindings === undefined ? {} : { bindings }),
              ...(decision.note === undefined ? {} : { note: decision.note }),
            },
          },
        } })
      })
      this.launch(state, this.projects.get(run.projectId))
      return this.get(run.runId)
    } catch (error) {
      this.authorization.revoke(run.runId)
      state.tokens.clear()
      if (audited) {
        await this.write(state, current => copyCheckpoint(current, { status: 'failed' }))
        this.active.delete(run.runId)
      }
      throw error
    } finally {
      this.decisions.delete(run.runId)
    }
  }

  /**
   * Retries only a previously failed item and then resumes downstream execution.
   * @param request - durable batch stage and item to rerun.
   * @returns updated checkpoint.
   */
  async retryBatchItem(request: Retry): Promise<Checkpoint> {
    const run = this.get(request.runId)
    const scope = this.scopeOfRun(run)
    const batch = run.stages[request.stagePath]?.batchItems
    const item = batch?.[request.itemKey]
    if (!terminal.has(run.status) || batch === undefined || (item?.status !== 'failed' && item?.status !== 'blocked')) {
      throw projectError('CONFLICT', 'Only a failed item in a settled batch can be retried')
    }
    this.assertScopeFree(run.projectId, scope, run.runId)
    this.admitting.set(run.runId, { projectId: run.projectId, scope })
    const state = this.state(run)
    const itemPath = this.itemPath(request.stagePath, request.itemKey)
    try {
      await this.write(state, (current) => {
        if (!terminal.has(current.status)) throw projectError('CONFLICT', 'Batch retry is already running')
        const stages: Record<string, WorkflowStage> = {}
        for (const [path, stage] of Object.entries(current.stages)) {
          if (path === itemPath || path.startsWith(itemPath + '/')) continue
          const ancestor = request.stagePath.startsWith(path + '/')
          stages[path] = path === request.stagePath
            ? { ...stage, status: 'pending', batchItems: { ...batch, [request.itemKey]: { ...item, status: 'pending' } } }
            : ancestor && stage.status !== 'succeeded' ? { ...stage, status: 'pending' } : stage
        }
        return copyCheckpoint(current, { status: 'running', stages })
      })
      this.launch(state, this.projects.get(run.projectId))
    } finally {
      this.admitting.delete(run.runId)
    }
    return this.get(run.runId)
  }

  /**
   * Cancels the exact invocation and waits for owned operations to release.
   * @param id - workflow invocation.
   * @returns final checkpoint.
   */
  async cancel(id: RunId): Promise<Checkpoint> {
    const run = this.get(id)
    if (terminal.has(run.status)) return run
    if (this.decisions.has(id)) throw projectError('CONFLICT', 'A human decision is being committed')
    const state = this.state(run)
    state.controller.abort()
    await state.task
    const current = this.get(id)
    if (current.status === 'pending' || current.status === 'awaiting-hitl') {
      await this.write(state, latest => copyCheckpoint(latest, { status: 'cancelled' }))
    }
    this.authorization.revoke(id)
    this.active.delete(id)
    return this.get(id)
  }

  /**
   * Aborts live work, preserving durable human decisions across plugin teardown.
   */
  async close(): Promise<void> {
    this.closing = true
    for (const listener of this.listeners) listener()
    const states = [...this.active.values()]
    for (const state of states) state.controller.abort()
    await Promise.allSettled(states.map(async (state) => {
      await state.task
      await state.writes
      this.authorization.revoke(state.id)
    }))
    this.listeners.clear()
    this.active.clear()
  }

  private scopeOfRun(run: Checkpoint): WorkflowLockScope {
    try {
      const root = this.catalog.getVersion(run.workflowId, run.workflowVersion)
      return resolveLockScope(root, run.rootArgs, reference => this.reference(run, reference))
    } catch {
      return { kind: 'project-exclusive' }
    }
  }

  private assertScopeFree(projectId: Checkpoint['projectId'], requested: WorkflowLockScope, exclude?: RunId): void {
    const fail = (existing: WorkflowLockScope) => {
      if (requested.kind === 'feature-scoped' && existing.kind === 'feature-scoped') {
        throw projectError('CONFLICT', 'A workflow is already running for an overlapping feature directory', {
          featureDir: requested.featureDir, conflictingFeatureDir: existing.featureDir,
        })
      }
      throw projectError('CONFLICT', 'A workflow is already running or awaiting approval for this project')
    }
    for (const [id, entry] of this.admitting) {
      if (id !== exclude && entry.projectId === projectId && scopesConflict(requested, entry.scope)) fail(entry.scope)
    }
    for (const [id, run] of this.runs.entries()) {
      if (id === exclude || run.projectId !== projectId || terminal.has(run.status)) continue
      const existing = this.scopeOfRun(run)
      if (scopesConflict(requested, existing)) fail(existing)
    }
  }

  private state(run: Checkpoint): ActiveRun {
    const existing = this.active.get(run.runId)
    if (existing !== undefined && !existing.controller.signal.aborted) return existing
    const created: ActiveRun = {
      id: run.runId, controller: new AbortController(), writes: Promise.resolve(), tokens: new Map(),
    }
    this.active.set(run.runId, created)
    return created
  }

  private async wait(id: RunId, signal: AbortSignal): Promise<Checkpoint> {
    const run = this.get(id)
    if (terminal.has(run.status) || this.closing) return run
    if (signal.aborted) return this.cancel(id)
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        unsubscribe()
        signal.removeEventListener('abort', abort)
      }
      const abort = () => {
        cleanup()
        void this.cancel(id).then(resolve, reject).catch(reject)
      }
      const unsubscribe = this.subscribe(() => {
        try {
          const current = this.get(id)
          if (!terminal.has(current.status) && !this.closing) return
          cleanup()
          resolve(current)
        } catch (error) {
          cleanup()
          reject(error instanceof Error ? error : new Error('Workflow checkpoint could not be read', { cause: error }))
        }
      })
      signal.addEventListener('abort', abort, { once: true })
    })
  }

  private launch(state: ActiveRun, project: ModelingProjectRecord): void {
    const task = this.execute(state, project)
    state.task = task
    void task.catch((error: unknown) => {
      state.controller.abort(error)
      for (const listener of this.listeners) listener()
    })
  }

  private async write(state: ActiveRun, change: (current: Checkpoint) => Checkpoint, initial?: Checkpoint): Promise<void> {
    const update = state.writes.then(async () => {
      const next = change(this.runs.get(state.id) ?? initial ?? this.get(state.id))
      await this.runs.put(state.id, { ...next, updatedAt: new Date().toISOString() })
      for (const listener of this.listeners) listener()
    })
    state.writes = update.then(() => {}, () => {})
    await update
  }

  private async execute(state: ActiveRun, project: ModelingProjectRecord): Promise<Checkpoint> {
    try {
      await this.write(state, run => copyCheckpoint(run, { status: 'running' }))
      const run = this.get(state.id)
      const root = this.catalog.getVersion(run.workflowId, run.workflowVersion)
      const { status } = await this.graph(state, project, root, root.workflowId, run.rootArgs)
      await this.write(state, current => copyCheckpoint(current, { status }))
    } catch (error) {
      if (!(error instanceof Suspension)) {
        const current = this.get(state.id)
        if (current.status !== 'awaiting-hitl' || !this.closing) {
          await this.write(state, run => copyCheckpoint(run, {
            status: state.controller.signal.aborted && !this.closing ? 'cancelled' : 'failed',
          }))
        }
      }
    }
    const result = this.get(state.id)
    if (terminal.has(result.status)) {
      this.authorization.revoke(state.id)
      this.active.delete(state.id)
    }
    return result
  }

  private referenceKey(reference: WorkflowReference): string {
    return reference.workflowId + '@' + (reference.kind === 'pinned' ? reference.version : 'follow-latest')
  }

  private reference(run: Checkpoint, reference: WorkflowReference): WorkflowDefinition {
    const version = run.resolvedVersions?.[this.referenceKey(reference)]
    return version === undefined ? this.catalog.resolve(reference) : this.catalog.getVersion(reference.workflowId, version)
  }

  private context(state: ActiveRun, project: ModelingProjectRecord, stagePath: string, values: Values): WorkflowStageContext {
    return { run: this.get(state.id), project, stagePath, values, signal: state.controller.signal }
  }

  private async graph(
    state: ActiveRun, project: ModelingProjectRecord, definition: WorkflowDefinition, path: string, input: Values,
  ): Promise<{ status: Status; outputs: Values }> {
    const { order, bodyIds, nodes } = orderWorkflow(definition, () => { throw projectError('WORKFLOW_CYCLE_DETECTED', 'Workflow graph contains a cycle') })
    const visited = new Map<string, StageResult>()
    const transfers = new Map<string, Values>()
    const incoming = (id: string) => definition.edges.filter(edge => edge.toNodeId === id)
    for (const node of order) {
      if (bodyIds.has(node.nodeId)) continue
      const edges = incoming(node.nodeId)
      const matching = edges.filter(edge => eligible(edge, visited.get(edge.fromNodeId) === undefined ? undefined
        : this.get(state.id).stages[path + '/' + edge.fromNodeId]))
      const required = edges.filter(edge => edge.condition === undefined)
      if (required.some(edge => !matching.includes(edge)) || (edges.length > 0 && matching.length === 0)) continue
      const conditional = edges.filter(edge => edge.condition !== undefined)
      if (conditional.length > 0 && !conditional.some(edge => matching.includes(edge))) continue

      let values: Record<string, Values[string]> = { ...input }
      for (const edge of matching) {
        const upstream = transfers.get(edge.fromNodeId) ?? {}
        values = { ...values, ...upstream }
        for (const [key, source] of Object.entries(edge.bindings ?? {})) {
          if (!executionInputs.has(key) && Object.hasOwn(upstream, source)) values[key] = upstream[source] ?? null
        }
      }
      const stagePath = path + '/' + node.nodeId
      const stage = await this.stage(state, project, node, stagePath, values, nodes)
      visited.set(node.nodeId, stage)
      const bindings = stage.details?.bindings
      if (bindings !== null && typeof bindings === 'object' && !Array.isArray(bindings)) values = { ...values, ...bindings }
      if (node.kind === 'skill') {
        delete values.exitCode
        delete values.childSessionId
      }
      if (typeof stage.details?.exitCode === 'number') values.exitCode = stage.details.exitCode
      if (typeof stage.details?.childSessionId === 'string') values.childSessionId = stage.details.childSessionId
      transfers.set(node.nodeId, values)
    }
    const outcomes: Status[] = []
    for (const [id, stage] of visited) {
      const routed = definition.edges.some(edge => edge.fromNodeId === id && visited.has(edge.toNodeId)
        && eligible(edge, this.get(state.id).stages[path + '/' + id]))
      if (!routed) outcomes.push(stage.status)
    }
    const outputs: Record<string, Values[string]> = {}
    for (const [id, stage] of visited) {
      if (stage.status !== 'succeeded') continue
      const values = transfers.get(id) ?? {}
      for (const output of definition.exposedContract.outputs) {
        if (!executionInputs.has(output) && Object.hasOwn(values, output)) outputs[output] = values[output] ?? null
      }
    }
    return { status: chooseStatus(outcomes), outputs }
  }

  private async stage(
    state: ActiveRun, project: ModelingProjectRecord, node: WorkflowNode, path: string, values: Values,
    nodes: ReadonlyMap<string, WorkflowNode>,
  ): Promise<WorkflowStage> {
    state.controller.signal.throwIfAborted()
    const prior = this.get(state.id).stages[path]
    if (prior !== undefined && terminal.has(prior.status)) return prior
    const attempts = (prior?.attempts ?? 0) + 1
    await this.putStage(state, path, { ...prior, status: 'running', attempts })
    const context = this.context(state, project, path, values)
    let outcome: StageResult
    try {
      outcome = await this.dispatch(state, node, context, nodes)
    } catch (error) {
      if (error instanceof Suspension || state.controller.signal.aborted) throw error
      const message = error instanceof Error ? error.message : 'Workflow operation failed'
      outcome = { status: 'failed', details: { message } }
    }
    const now = this.get(state.id).stages[path]
    const completed = { ...now, ...outcome, attempts }
    await this.putStage(state, path, completed)
    return completed
  }

  private async dispatch(
    state: ActiveRun, node: WorkflowNode, context: WorkflowStageContext, nodes: ReadonlyMap<string, WorkflowNode>,
  ): Promise<StageResult> {
    switch (node.kind) {
      case 'skill': return this.skill(state, node, context)
      case 'subworkflow': {
        const child = this.reference(context.run, node.reference)
        const { status, outputs } = await this.graph(state, context.project, child, context.stagePath + '/' + child.workflowId, { ...context.values })
        return { status, details: { bindings: outputs } }
      }
      case 'foreach': return this.batch(state, node, context, this.body(nodes, node.bodyNodeId),
        Array.from(nodes.values()).some(stage => stage.kind === 'merge' && stage.batchNodeId === node.nodeId))
      case 'merge': return this.merge(node, context, nodes)
      case 'gate': {
        const result = await this.gate(state, node.rule, context)
        return { status: result.passed ? 'succeeded' : 'blocked', details: result.details }
      }
      case 'loop': return this.loop(state, node, context, this.body(nodes, node.bodyNodeId))
      case 'hitl': return this.hitl(state, node, context)
      default: return assertNever(node)
    }
  }

  private async merge(node: NodeOf<'merge'>, context: WorkflowStageContext, nodes: ReadonlyMap<string, WorkflowNode>): Promise<StageResult> {
    const batch = nodes.get(node.batchNodeId)
    const stagePath = context.stagePath.slice(0, context.stagePath.lastIndexOf('/') + 1) + node.batchNodeId
    const stage = context.run.stages[stagePath]
    if (batch?.kind !== 'foreach' || stage?.status !== 'succeeded') {
      throw projectError('INVALID_WORKFLOW', 'Merge requires a completed ForEach stage')
    }
    const items = stage.details?.mergeInputs
    if (!Array.isArray(items) || items.length === 0 || items.length !== Object.keys(stage.batchItems ?? {}).length) {
      throw projectError('INVALID_WORKFLOW', 'Merge requires the completed ForEach inputs')
    }
    const values = items.flatMap(item => item !== null && typeof item === 'object' && !Array.isArray(item) ? [item] : [])
    if (values.length !== items.length) throw projectError('INVALID_WORKFLOW', 'Stored ForEach merge inputs are invalid')
    await this.runtime.merge(values, context)
    return { status: 'succeeded', details: { bindings: { 'requirement_relations.json': 'requirement_relations.json' } } }
  }

  private body(nodes: ReadonlyMap<string, WorkflowNode>, id: string): WorkflowNode {
    const body = nodes.get(id)
    if (body === undefined) throw projectError('INVALID_WORKFLOW', 'Missing controlled workflow body')
    return body
  }

  private async hitl(state: ActiveRun, node: NodeOf<'hitl'>, context: WorkflowStageContext): Promise<StageResult> {
    const stageDetails = context.run.stages[context.stagePath]?.details
    const route = stageDetails?.route
    if (route === 'approve') {
      if (node.lockItemization === true) {
        const locked = await this.runtime.lockItemization(context)
        if (locked.length > 0) {
          await this.dialogue(state, context.stagePath, node.label, 'deliver', 'Locked itemization baseline', locked)
        }
      }
      const bindings = stageDetails?.bindings
      return { status: 'succeeded', details: { route, ...(bindings === undefined ? {} : { bindings }) } }
    }
    if (route === 'reject') return { status: 'blocked', details: { route } }
    const scopeDetail = node.useProjectGraphdb === true && node.request.kind === 'graphdb-auth'
      ? { ...node.request, scope: { ...node.request.scope, ...this.runtime.graphdbScope(context) } } : node.request
    const request: PendingHitl = {
      gateId: 'gate-' + randomBytes(16).toString('hex'), stagePath: context.stagePath,
      createdAt: new Date().toISOString(), kind: scopeDetail.kind, scopeDetail,
    }
    await this.write(state, (run) => {
      if (run.pendingHitl !== undefined) return run
      const stage = run.stages[context.stagePath]
      return copyCheckpoint(run, { status: 'awaiting-hitl', pendingHitl: request, stages: {
        ...run.stages, [context.stagePath]: { ...stage, status: 'awaiting-hitl', attempts: stage?.attempts ?? 1 },
      } })
    })
    throw new Suspension()
  }

  private async skill(state: ActiveRun, node: NodeOf<'skill'>, context: WorkflowStageContext): Promise<StageResult> {
    const values = { ...context.values, ...node.args }
    const stage = { ...context, values }
    if (node.snapshotBefore !== undefined) await this.runtime.snapshot(node.snapshotBefore, stage)
    const operation = privilegedOperations.get(node.skillName)
    let result
    if (operation !== undefined) {
      const grant = state.tokens.get(operation)
      if (grant === undefined) throw projectError('AUTHORIZATION_REQUIRED', 'GraphDB authorization is required before this Skill can run')
      state.tokens.delete(operation)
      result = await this.runtime.graphdb(operation, grant.scope, grant.token, stage)
    } else {
      result = await this.pool.run(context.project.projectId, context.run.sessionId, context.signal,
        () => this.runtime.executeSkill(node, stage,
          childId => this.dialogue(state, context.stagePath, node.label, 'delegate', 'Host', [], childId)))
    }
    const locked = node.lockItemization === true ? await this.runtime.lockItemization(stage) : []
    const artifacts = locked.length > 0 ? locked : result.artifactPaths
    await this.dialogue(state, context.stagePath, node.label, 'deliver', result.summary, artifacts, result.childSessionId)
    const snapshotId = node.snapshotAfter === undefined ? undefined : await this.runtime.snapshot(node.snapshotAfter, stage)
    const bindings = node.snapshotAfter === 'ttl-generated' && typeof snapshotId === 'string'
      ? { ...(result.bindings ?? {}), ttlSnapshotId: snapshotId } : result.bindings
    return { status: 'succeeded', details: {
      ...(result.childSessionId === undefined ? {} : { childSessionId: result.childSessionId }),
      ...(result.exitCode === undefined ? {} : { exitCode: result.exitCode }),
      ...(bindings === undefined ? {} : { bindings }),
    } }
  }

  private async gate(
    state: ActiveRun, rule: NodeOf<'gate'>['rule'], context: WorkflowStageContext,
  ): Promise<GateEvaluation> {
    const markdown = statusOf(context.values, 'featureMdPath')
    const directory = statusOf(context.values, 'featureDir') ?? (typeof markdown === 'string' ? posix.dirname(markdown) : undefined)
    const exitCode = statusOf(context.values, 'exitCode')
    const result = await evaluateGate(rule, {
      root: context.project.workspaceRoot, signal: context.signal,
      ...(typeof directory !== 'string' || directory === '.' ? {} : { artifactDirectory: directory }),
      ...(typeof exitCode === 'number' ? { exitCode } : {}),
    }, this.catalog.evaluator)
    await this.projects.appendAudit({
      projectId: context.run.projectId, sessionId: context.run.sessionId, runId: context.run.runId,
      category: 'gate', targetResource: context.stagePath, actor: 'workflow-engine',
      scopeSummary: rule.kind, decision: result.passed ? 'passed' : 'blocked', details: result.details,
    })
    await this.write(state, run => ({ ...run, gateResults: [...run.gateResults, { stagePath: context.stagePath, rule, ...result }] }))
    return result
  }

  private async loop(
    state: ActiveRun, node: NodeOf<'loop'>, context: WorkflowStageContext, body: WorkflowNode,
  ): Promise<StageResult> {
    const child = statusOf(context.values, 'childSessionId')
    if (typeof child !== 'string') throw projectError('INVALID_WORKFLOW', 'Repair loop requires a continuable upstream child Session')
    const maximum = node.maxRetries ?? this.config.maxRetries
    const values = { ...context.values }
    for (let attempt = 0; attempt <= maximum; attempt++) {
      const result = await this.gate(state, node.until, { ...context, values })
      if (result.passed) return { status: 'succeeded', details: result.details }
      if (attempt === maximum) return { status: 'blocked', details: result.details }
      const repairHint = body.kind === 'skill' && body.skillName === 'requirement-dsl-alignment'
        ? ' After editing DSL files, re-run requirement-analysis-pipeline/scripts/build_dsl_map.py and scripts/alignment_runner.py in formal mode.'
        : ''
      const challenge = 'Repair the upstream output using this gate evidence: ' + JSON.stringify(result.details) + repairHint
      await this.dialogue(state, context.stagePath, body.label, 'challenge', challenge, [], child)
      const revision = await this.pool.run(context.project.projectId, context.run.sessionId, context.signal,
        () => this.runtime.challenge(child, challenge, context))
      if (revision.exitCode === undefined) delete values.exitCode
      else values.exitCode = revision.exitCode
      await this.dialogue(state, context.stagePath, body.label, 'revise', revision.summary, revision.artifactPaths, child)
    }
    return { status: 'blocked' }
  }

  private itemPath(path: string, key: string): string {
    return path + '/[' + encodeURIComponent(key) + ']'
  }

  private async batch(
    state: ActiveRun, node: NodeOf<'foreach'>, context: WorkflowStageContext, body: WorkflowNode, preserveMergeInputs: boolean,
  ): Promise<StageResult> {
    const items = await this.runtime.batchItems(node.itemsBinding, context)
    const keys = new Set(items.map(item => item.key))
    if (items.length === 0 || keys.size !== items.length) throw projectError('INVALID_WORKFLOW', 'ForEach requires nonempty items with distinct keys')
    let cursor = 0
    const work = async () => {
      for (;;) {
        if (this.get(state.id).pendingHitl !== undefined) return
        const item = items[cursor++]
        if (item === undefined) return
        await this.batchItem(state, context, body, item)
      }
    }
    const limit = this.projects.get(context.project.projectId).maxConcurrency ?? this.config.maxConcurrency
    const workers = Math.min(items.length, node.concurrency ?? limit, limit)
    const results = await Promise.allSettled(Array.from({ length: workers }, work))
    const error = results.find(result => result.status === 'rejected')
    if (error !== undefined) throw error.reason
    if (this.get(state.id).pendingHitl !== undefined) throw new Suspension()
    const latest = this.get(state.id).stages[context.stagePath]?.batchItems ?? {}
    const status = chooseStatus(items.map(item => latest[item.key]?.status ?? 'failed'))
    if (status === 'succeeded' && node.mergeRelationDeltas === true) {
      await this.runtime.merge(items.map(item => item.values), context)
    }
    if (status === 'succeeded' && preserveMergeInputs) return { status, details: { mergeInputs: items.map(item => item.values) } }
    return { status }
  }

  private async batchItem(
    state: ActiveRun, context: WorkflowStageContext, body: WorkflowNode, item: { readonly key: string; readonly values: Values },
  ): Promise<void> {
    const path = context.stagePath
    const prior = this.get(state.id).stages[path]?.batchItems?.[item.key]
    if (prior !== undefined && terminal.has(prior.status)) return
    const attempts = (prior?.attempts ?? 0) + 1
    const update = (value: BatchItem) => this.write(state, (current) => {
      const stage = current.stages[path] ?? { status: 'running', attempts: 1 }
      return { ...current, stages: { ...current.stages, [path]: { ...stage, batchItems: { ...stage.batchItems, [item.key]: value } } } }
    })
    await update({ status: 'running', attempts })
    const stage = await this.stage(state, context.project, body, this.itemPath(path, item.key) + '/' + body.nodeId,
      { ...context.values, ...normalizePaths(context.project.workspaceRoot, item.values) }, new Map())
    await update({
      status: stage.status === 'blocked' ? 'failed' : stage.status, attempts,
      ...(stage.details === undefined ? {} : { details: stage.details }),
    })
  }

  private putStage(state: ActiveRun, path: string, stage: WorkflowStage): Promise<void> {
    return this.write(state, run => ({ ...run, stages: { ...run.stages, [path]: stage } }))
  }

  private dialogue(
    state: ActiveRun, stagePath: string, role: string, speechAct: Turn['speechAct'], summary: string,
    artifacts: readonly string[], childSessionId?: string,
  ): Promise<void> {
    const artifactPaths = artifacts.map(path => relativePathSchema.parse(path))
    const outbound = speechAct === 'delegate' || speechAct === 'challenge'
    return this.write(state, run => ({
      ...run, dialogueTurns: [...run.dialogueTurns, {
        seq: run.dialogueTurns.length, stagePath, fromRole: outbound ? 'Host' : role, toRole: outbound ? role : 'Host',
        speechAct, summary: summary.slice(0, 2000), childSessionId, artifactPaths, timestamp: Date.now(),
      }].map(({ childSessionId: child, ...turn }) => ({ ...turn, ...(child === undefined ? {} : { childSessionId: child }) })),
      deliverables: [...new Set([...run.deliverables, ...artifactPaths])],
    }))
  }
}
