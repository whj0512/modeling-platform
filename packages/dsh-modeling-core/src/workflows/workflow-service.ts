/** Owns the durable workflow catalog and validates graphs before publication or execution. */
import type { KvTable } from '@deepseek-ai/dsh-storage-domain'
import { assertNever, MODELING_ERROR_CODES, promptTemplateSpecSchema, workflowDefinitionSchema } from '@modeling/dsh-modeling-protocol'
import type {
  GraphdbOperation, ModelingErrorCode, PromptTemplateSpec, SkillIoContract, SkillMetaRecord, SkillName,
  WorkflowDefinition, WorkflowDiagnostic, WorkflowId, WorkflowNode, WorkflowRecord, WorkflowReference,
} from '@modeling/dsh-modeling-protocol'

import { projectError } from '../projects/path-safety.ts'
import type { ModelingPromptTemplateService } from '../templates/template-service.ts'
import type { GateEvaluator } from './gate-evaluator.ts'
import { validateGateExpression } from './gate-evaluator.ts'

type Table<K extends string, V> = Pick<KvTable<K, V>, 'get' | 'put' | 'delete' | 'entries'>
type SkillContract = Pick<SkillMetaRecord, 'ioContract' | 'securityLevel'>
type SelectVersion = (reference: WorkflowReference) => WorkflowDefinition
type Issue = (message: string, path: readonly string[], code?: ModelingErrorCode, severity?: 'error' | 'warning') => void

/** Actual operations implemented by the scoped GraphDB execution adapters. */
export const privilegedOperations: ReadonlyMap<string, GraphdbOperation> = new Map([
  ['graphdb-upload', 'append-abox'], ['relation-inference', 'run-inference'],
])

/**
 * Produces the dual execution order and identifies nodes owned by control stages.
 * @param definition - graph being traversed.
 * @param onCycle - receives a complete local cycle.
 * @returns dependencies before their consumers and the set of control-owned bodies.
 */
export function orderWorkflow(definition: WorkflowDefinition, onCycle: (path: readonly string[]) => void) {
  const nodes = new Map(definition.nodes.map(node => [node.nodeId, node]))
  const order: WorkflowNode[] = []
  const bodyIds = new Set(definition.nodes.flatMap(node =>
    node.kind === 'foreach' || node.kind === 'loop' ? [node.bodyNodeId] : []))
  const active = new Set<string>()
  const done = new Set<string>()
  function visit(id: string, path: readonly string[]): void {
    const node = nodes.get(id)
    if (node === undefined || done.has(id)) return
    if (active.has(id)) {
      onCycle([...path.slice(path.indexOf(id)), id])
      return
    }
    active.add(id)
    for (const edge of definition.edges) if (edge.toNodeId === id) visit(edge.fromNodeId, [...path, id])
    if (node.kind === 'loop' || node.kind === 'foreach') visit(node.bodyNodeId, [...path, id])
    active.delete(id)
    done.add(id)
    order.push(node)
  }
  for (const node of definition.nodes) visit(node.nodeId, [])
  return { order, bodyIds, nodes }
}

function missingInputs(contract: SkillIoContract, available: ReadonlySet<string>) {
  return contract.inputs.filter(input => !available.has(input.replace(/\?$/, '')))
}

function derivedTemplate(definition: WorkflowDefinition, supplied?: PromptTemplateSpec): PromptTemplateSpec {
  const id = definition.promptTemplateId ?? definition.workflowId
  return promptTemplateSpecSchema.parse(supplied ?? {
    recordSchemaVersion: 1, source: 'workflow', templateId: id, slashName: definition.workflowId.toLowerCase(),
    label: definition.label, aliases: [], targetKind: 'workflow', targetId: definition.workflowId,
    autoContextBindings: ['workspace-root'],
    userSlots: Object.entries(definition.exposedContract.params).map(([key, type]) => ({
      key, label: key === 'source' ? 'MinerU Markdown' : key,
      type: key === 'featureMdPath' ? 'feature-select' : type === 'path' ? 'file-select' : 'text',
      ...(key === 'source' ? { fileFormats: ['md'] } : {}), required: true,
    })),
    immutableGuardrails: ['已锁定的原文与平台版本目录保持只读。高危操作需要在根会话中显式授权。'],
    expectedArtifacts: definition.exposedContract.outputs,
    promptBodyTemplate: '运行 ' + definition.label + '。',
  })
}

/** Registers a workflow draft and its optional authored slash template. */
export interface WorkflowTemplateBundle {
  readonly definition: WorkflowDefinition
  readonly template?: PromptTemplateSpec
}

/** Cordis extension surface for deterministic evaluators and authored templates. */
export interface ModelingWorkflows {
  /** Registers a named gate implementation and releases it on disposal. */
  registerGateEvaluator(id: string, evaluator: GateEvaluator): () => void
  /** Registers a workflow template bundle and releases it on disposal. */
  registerWorkflowTemplate(bundle: WorkflowTemplateBundle): () => void
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Modeling workflow extension registrations owned by the Host plugin. */
    modelingWorkflows: ModelingWorkflows
  }
}

/** Validates, persists and resolves workflow versions used by the dispatcher. */
export class ModelingWorkflowService implements ModelingWorkflows {
  private readonly evaluators = new Map<string, GateEvaluator>()
  private readonly bundles = new Map<WorkflowId, WorkflowTemplateBundle>()
  private changes = Promise.resolve()

  /**
   * Binds native workflow tables and the existing prompt and Skill catalogs.
   * @param workflows - persisted workflow metadata.
   * @param versions - durable version table.
   * @param templates - publication and retirement of independent slash entries.
   * @param skillContract - current active native Skill contract.
   */
  constructor(
    private readonly workflows: Table<WorkflowId, WorkflowRecord>,
    private readonly versions: Table<string, WorkflowDefinition>,
    private readonly templates: Pick<ModelingPromptTemplateService, 'publishWorkflowTemplate' | 'removeWorkflowTemplate'>,
    private readonly skillContract: (name: SkillName) => SkillContract | undefined,
  ) {}

  /**
   * Lists current workflow catalog records.
   * @param status - optional visibility filter.
   * @returns current persisted and extension workflow records.
   */
  list(status?: WorkflowRecord['status']): readonly WorkflowRecord[] {
    const records = new Map(this.workflows.entries())
    for (const [id, { definition }] of this.bundles) {
      if (!records.has(id)) records.set(id, this.record(definition, definition.status === 'published' ? definition.version : undefined))
    }
    return Array.from(records.values()).filter(record => status === undefined || record.status === status)
  }

  /**
   * Loads a specific version independently of its current catalog pointer.
   * @param id - workflow identity.
   * @param version - exact version.
   * @returns the stored definition.
   */
  getVersion(id: WorkflowId, version: string): WorkflowDefinition {
    const extension = this.bundles.get(id)?.definition
    const value = this.versions.get(id + '@' + version) ?? (extension?.version === version ? extension : undefined)
    if (value === undefined) throw projectError('NOT_FOUND', 'Workflow version does not exist', { workflowId: id, version })
    return value
  }

  /**
   * Resolves a currently available immutable publication.
   * @param reference - pinned release or current publication pointer.
   * @returns the published definition.
   */
  resolve(reference: WorkflowReference): WorkflowDefinition {
    const catalog = this.workflows.get(reference.workflowId)
    if (catalog === undefined && !this.bundles.has(reference.workflowId)) {
      throw projectError('NOT_FOUND', 'Workflow is absent from the catalog', { workflowId: reference.workflowId })
    }
    const version = reference.kind === 'pinned' ? reference.version
      : catalog?.latestPublishedVersion ?? this.bundles.get(reference.workflowId)?.definition.version
    if (catalog?.status === 'archived' || version === undefined) {
      throw projectError('NOT_FOUND', 'Workflow has no available publication', { workflowId: reference.workflowId })
    }
    const definition = this.getVersion(reference.workflowId, version)
    if (definition.status !== 'published') throw projectError('INVALID_WORKFLOW', 'Referenced workflow version is unpublished')
    return definition
  }

  /**
   * Registers an evaluator owned by another Cordis effect.
   * @param id - evaluator identity.
   * @param evaluator - deterministic predicate implementation.
   * @returns idempotent unregister function.
   */
  registerGateEvaluator(id: string, evaluator: GateEvaluator): () => void {
    return this.register(this.evaluators, id, evaluator)
  }

  /**
   * Retrieves a registered evaluator.
   * @param id - evaluator identity.
   * @returns implementation while its registration is live.
   */
  readonly evaluator = (id: string): GateEvaluator | undefined => this.evaluators.get(id)

  /**
   * Registers a workflow and optional authored template for the caller's lifetime.
   * @param bundle - extension contribution.
   * @returns idempotent unregister function.
   */
  registerWorkflowTemplate(bundle: WorkflowTemplateBundle): () => void {
    const definition = workflowDefinitionSchema.parse(bundle.definition)
    const template = derivedTemplate(definition, bundle.template)
    if (template.source !== 'workflow' || template.targetKind !== 'workflow' || template.targetId !== definition.workflowId) {
      throw projectError('INVALID_WORKFLOW', 'Workflow template must address its own workflow')
    }
    return this.register(this.bundles, definition.workflowId, { definition, template })
  }

  /**
   * Exposes active extension templates in the manual slash catalog.
   * @returns templates associated with an available published graph.
   */
  extensionTemplates(): readonly PromptTemplateSpec[] {
    return Array.from(this.bundles.values()).flatMap(({ definition, template }) =>
      definition.status === 'published' && template !== undefined ? [template] : [])
  }

  /**
   * Searches viable workflow versions for direct Skill references.
   * @param names - target Skill names.
   * @returns catalog records that currently reference the supplied Skills.
   */
  findReferences(names: ReadonlySet<SkillName>): readonly WorkflowRecord[] {
    const definitions = [...Array.from(this.versions.entries(), ([, value]) => value),
      ...Array.from(this.bundles.values(), bundle => bundle.definition)]
    const referenced = new Set(definitions.filter(definition => definition.nodes.some(node =>
      node.kind === 'skill' && names.has(node.skillName))).map(definition => definition.workflowId))
    return this.list().filter(record => record.status !== 'archived' && referenced.has(record.workflowId))
  }

  /**
   * Validates graph structure, contracts and graph-scoped authorization.
   * @param definition - candidate graph.
   * @param select - resolver used to freeze dependencies for a run.
   * @returns ordered actionable diagnostics.
   */
  dryRun(definition: WorkflowDefinition, select: SelectVersion = reference => this.resolve(reference)): readonly WorkflowDiagnostic[] {
    const issues: WorkflowDiagnostic[] = []
    const report: Issue = (message, path, code = MODELING_ERROR_CODES.INVALID_WORKFLOW, severity = 'error') => {
      issues.push({ severity, code, message, path })
    }
    const done = new Set<string>()
    const active = new Set<WorkflowId>()
    const walk = (current: WorkflowDefinition, ancestors: readonly WorkflowId[]) => {
      if (active.has(current.workflowId)) {
        report('Nested workflow cycle', [...ancestors.slice(ancestors.indexOf(current.workflowId)), current.workflowId],
          MODELING_ERROR_CODES.WORKFLOW_CYCLE_DETECTED)
        return
      }
      const key = current.workflowId + '@' + current.version
      if (done.has(key)) return
      active.add(current.workflowId)
      this.checkGraph(current, [...ancestors, current.workflowId], report, (reference) => {
        const target = reference.workflowId === definition.workflowId ? definition : select(reference)
        walk(target, [...ancestors, current.workflowId])
        return target
      })
      active.delete(current.workflowId)
      done.add(key)
    }
    walk(definition, [])
    return issues
  }

  /**
   * Saves a mutable draft and rejects unresolvable or unsafe graphs.
   * @param definition - proposed graph.
   * @returns the stored draft.
   */
  async saveDraft(definition: WorkflowDefinition): Promise<WorkflowDefinition> {
    return this.change(async () => {
      const draft = { ...definition, status: 'draft' } as const
      this.assertValid(draft)
      const key = draft.workflowId + '@' + draft.version
      if (this.versions.get(key)?.status === 'published') throw projectError('CONFLICT', 'Published workflow versions are immutable')
      const latest = this.workflows.get(draft.workflowId)?.latestPublishedVersion
      await this.versions.put(key, draft)
      await this.workflows.put(draft.workflowId, this.record(draft, latest))
      return draft
    })
  }

  /**
   * Publishes a draft or repairs an incomplete publication pointer.
   * @param id - workflow identity.
   * @param version - version of the draft.
   * @returns immutable publication.
   */
  async publish(id: WorkflowId, version: string): Promise<WorkflowDefinition> {
    return this.change(async () => {
      const original = this.getVersion(id, version)
      const published = this.freezeReferenceContracts({ ...original, status: 'published' })
      this.assertValid(published)
      const key = id + '@' + version
      if (original.status !== 'published') await this.versions.put(key, published)
      await this.templates.publishWorkflowTemplate(derivedTemplate(published, this.bundles.get(id)?.template))
      await this.workflows.put(id, this.record(published, version))
      return published
    })
  }

  /**
   * Retires a workflow without deleting its replayable versions.
   * @param id - workflow identity.
   * @returns archived catalog state.
   */
  async archive(id: WorkflowId): Promise<WorkflowRecord> {
    return this.change(async () => {
      const existing = this.workflows.get(id)
      if (existing === undefined) throw projectError('NOT_FOUND', 'Workflow does not exist')
      const next = { ...existing, status: 'archived', updatedAt: new Date().toISOString() } as const
      await this.workflows.put(id, next)
      const version = existing.latestPublishedVersion
      if (version !== undefined) {
        const previous = this.getVersion(id, version)
        await this.templates.removeWorkflowTemplate(previous.promptTemplateId ?? id)
      }
      return next
    })
  }

  /**
   * Removes unpublished or retired catalog records, preserving released graphs for runs.
   * @param id - workflow identity.
   */
  async delete(id: WorkflowId): Promise<void> {
    await this.change(async () => {
      const existing = this.workflows.get(id)
      if (existing === undefined) throw projectError('NOT_FOUND', 'Workflow does not exist')
      if (existing.status === 'published' || (existing.status !== 'archived' && existing.latestPublishedVersion !== undefined)) {
        throw projectError('CONFLICT', 'Archive the workflow before deletion')
      }
      const references = Array.from(this.versions.entries()).some(([, definition]) =>
        definition.workflowId !== id && this.workflows.get(definition.workflowId)?.status !== 'archived'
        && definition.nodes.some(node => node.kind === 'subworkflow' && node.reference.workflowId === id))
      if (references) throw projectError('CONFLICT', 'Workflow is referenced by another workflow', { workflowId: id })
      for (const [key, definition] of this.versions.entries()) {
        if (definition.workflowId === id && definition.status !== 'published') await this.versions.delete(key)
      }
      await this.workflows.delete(id)
    })
  }

  /**
   * Seeds predesigned releases even when their required Skill packages have not been installed yet.
   * Execution still applies the same strict Dry-Run as user-authored publications.
   * @param bundles - bundled immutable releases and templates.
   * @param variants - pinned entry points that leave the publication pointer unchanged.
   */
  async seed(bundles: readonly WorkflowTemplateBundle[], variants: readonly WorkflowDefinition[] = []): Promise<void> {
    await this.change(async () => {
      for (const { definition, template } of bundles) {
        const current = this.workflows.get(definition.workflowId)
        const key = definition.workflowId + '@' + definition.version
        if (current !== undefined) {
          if (current.status === 'published' && current.latestPublishedVersion === definition.version) {
            await this.versions.put(key, definition)
            if (template !== undefined) {
              await this.templates.publishWorkflowTemplate(derivedTemplate(definition, template))
            }
          }
          continue
        }
        if (this.versions.get(key) === undefined) await this.versions.put(key, definition)
        await this.templates.publishWorkflowTemplate(derivedTemplate(definition, template))
        await this.workflows.put(definition.workflowId, this.record(definition, definition.version))
      }
      for (const definition of variants) {
        const key = definition.workflowId + '@' + definition.version
        if (this.versions.get(key) === undefined) await this.versions.put(key, definition)
      }
    })
  }

  /**
   * Fails before side effects if the resolved graph has a blocking diagnostic.
   * @param definition - graph to validate.
   * @param select - optional version resolver.
   */
  assertValid(definition: WorkflowDefinition, select?: SelectVersion): void {
    const issues = this.dryRun(definition, select)
    const first = issues.find(issue => issue.severity === 'error')
    if (first === undefined) return
    const code = Object.entries(MODELING_ERROR_CODES).find(([, value]) => value === first.code)?.[0]
    switch (code) {
      case 'WORKFLOW_CYCLE_DETECTED': throw projectError(code, first.message, { path: [...first.path] })
      case 'MISSING_AUTH_GATE': throw projectError(code, first.message, { path: [...first.path] })
      default: throw projectError('INVALID_WORKFLOW', first.message, { path: [...first.path] })
    }
  }

  private checkGraph(
    definition: WorkflowDefinition, path: readonly string[], issue: Issue, select: SelectVersion,
  ): void {
    const { order, bodyIds, nodes } = orderWorkflow(definition, (cycle) => {
      issue('Control-flow cycle', [...path, ...cycle], MODELING_ERROR_CODES.WORKFLOW_CYCLE_DETECTED)
    })
    if (nodes.size !== definition.nodes.length || nodes.size === 0) issue('Expected a nonempty graph with unique node IDs', path)
    for (const edge of definition.edges) {
      if (!nodes.has(edge.fromNodeId) || !nodes.has(edge.toNodeId)) issue('Edge refers to a missing stage', [...path, edge.fromNodeId, edge.toNodeId])
      if (bodyIds.has(edge.fromNodeId) || bodyIds.has(edge.toNodeId)) issue('A control-owned body cannot participate in top-level edges', path)
    }
    const seen = new Map<string, ReadonlySet<string>>()
    const contracts = new Map<string, SkillIoContract>()
    for (const node of order) {
      const nodePath = [...path, node.nodeId]
      const contract = this.nodeContract(node, contracts, select, nodePath, issue)
      if (contract !== undefined) contracts.set(node.nodeId, contract)
      if (bodyIds.has(node.nodeId)) continue
      const incoming = definition.edges.filter(edge => edge.toNodeId === node.nodeId)
      const available = new Set(definition.exposedContract.inputs.map(input => input.replace(/\?$/, '')))
      for (const edge of incoming) {
        for (const value of seen.get(edge.fromNodeId) ?? []) available.add(value)
        for (const [input, output] of Object.entries(edge.bindings ?? {})) {
          const source = seen.get(edge.fromNodeId) ?? new Set()
          if (!source.has(output)) issue('Edge binding has no declared source: ' + output, nodePath)
          else available.add(input)
        }
      }
      if (contract !== undefined) {
        for (const input of missingInputs(contract, available)) {
          issue('Missing upstream artifact: ' + input, nodePath, undefined, input.endsWith('?') ? 'warning' : 'error')
        }
        for (const output of contract.outputs) available.add(output)
      }
      seen.set(node.nodeId, available)
      this.checkAuthorization(node, definition, nodes, nodePath, issue)
    }
  }

  private nodeContract(
    node: WorkflowNode, contracts: ReadonlyMap<string, SkillIoContract>,
    select: SelectVersion, path: readonly string[], issue: Issue,
  ): SkillIoContract | undefined {
    switch (node.kind) {
      case 'skill': {
        const contract = this.skillContract(node.skillName)
        if (contract === undefined) issue('Native Skill unavailable: ' + node.skillName, path)
        return contract?.ioContract
      }
      case 'subworkflow': {
        try {
          const target = select(node.reference).exposedContract
          if (node.reference.kind === 'follow-latest' && node.reference.expectedContract !== undefined) {
            const expected = node.reference.expectedContract
            if (missingInputs(target, new Set(expected.inputs)).some(input => !input.endsWith('?'))
              || expected.outputs.some(output => !target.outputs.includes(output))
              || Object.entries(target.params).some(([key, value]) => expected.params[key] !== value)) {
              issue('Follow-latest dependency changed its exposed contract', path)
            }
          }
          return target
        } catch (error) {
          issue(error instanceof Error ? error.message : 'Subworkflow is unavailable', path)
          return undefined
        }
      }
      case 'foreach':
      case 'loop': {
        if (node.kind === 'loop') this.checkRule(node.until, path, issue)
        const body = contracts.get(node.bodyNodeId)
        if (body === undefined) issue('Control node must reference a Skill or subworkflow body', path)
        return body
      }
      case 'gate':
        this.checkRule(node.rule, path, issue)
        return undefined
      case 'hitl': return undefined
      default: return assertNever(node)
    }
  }

  private checkRule(rule: Extract<WorkflowNode, { kind: 'gate' }>['rule'], path: readonly string[], issue: Issue): void {
    if (rule.kind === 'custom-evaluator' && this.evaluator(rule.evaluatorId) === undefined) issue('Missing gate evaluator: ' + rule.evaluatorId, path)
    if (rule.kind !== 'json-expr') return
    try {
      validateGateExpression(rule.expr)
    } catch (error) {
      issue(error instanceof Error ? error.message : 'Invalid gate expression', path)
    }
  }

  private checkAuthorization(
    node: WorkflowNode, graph: WorkflowDefinition, nodes: ReadonlyMap<string, WorkflowNode>, path: readonly string[], issue: Issue,
  ): void {
    const target = node.kind === 'foreach' || node.kind === 'loop' ? nodes.get(node.bodyNodeId) : node
    if (target?.kind !== 'skill' || this.skillContract(target.skillName)?.securityLevel !== 'privileged-auth') return
    const operation = privilegedOperations.get(target.skillName)
    const visited = new Set<string>()
    const unguarded = (id: string): boolean => {
      if (visited.has(id)) return false
      visited.add(id)
      const incoming = graph.edges.filter(edge => edge.toNodeId === id)
      return incoming.length === 0 || incoming.some((edge) => {
        const parent = nodes.get(edge.fromNodeId)
        if (operation !== undefined && parent?.kind === 'hitl' && parent.request.kind === 'graphdb-auth'
          && parent.request.scope.allowedOps.includes(operation) && (edge.condition === 'approve' || edge.condition === 'passed')) return false
        return unguarded(edge.fromNodeId)
      })
    }
    if (operation === undefined || unguarded(node.nodeId)) {
      issue('A privileged Skill requires matching authorization on every execution path', path, MODELING_ERROR_CODES.MISSING_AUTH_GATE)
    }
  }

  private freezeReferenceContracts(definition: WorkflowDefinition): WorkflowDefinition {
    const freeze = (reference: WorkflowReference) => reference.kind === 'pinned' || reference.expectedContract !== undefined
      ? reference : { ...reference, expectedContract: this.resolve(reference).exposedContract }
    return {
      ...definition,
      nodes: definition.nodes.map(node => node.kind === 'subworkflow' ? { ...node, reference: freeze(node.reference) } : node),
      subWorkflowRefs: definition.subWorkflowRefs.map(freeze),
    }
  }

  private record(definition: WorkflowDefinition, version?: string): WorkflowRecord {
    return {
      recordSchemaVersion: 1, workflowId: definition.workflowId, label: definition.label,
      status: version !== undefined && definition.status === 'draft' ? 'published' : definition.status,
      ...(version === undefined ? {} : { latestPublishedVersion: version }), updatedAt: new Date().toISOString(),
    }
  }

  private register<K, V>(map: Map<K, V>, key: K, value: V): () => void {
    if (map.has(key)) throw projectError('CONFLICT', 'Workflow extension identity is already registered')
    map.set(key, value)
    return () => { if (map.get(key) === value) map.delete(key) }
  }

  private change<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.changes.then(operation)
    this.changes = next.then(() => {}, () => {})
    return next
  }
}
