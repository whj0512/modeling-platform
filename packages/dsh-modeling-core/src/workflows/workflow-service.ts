/** Owns the durable workflow catalog and validates graphs before publication or execution. */
import type { KvTable } from '@deepseek-ai/dsh-storage-domain'
import { assertNever, identifierSchema, MODELING_ERROR_CODES, normalizeToKebabName, promptTemplateSpecSchema, workflowDefinitionSchema } from '@modeling/dsh-modeling-protocol'
import type {
  GraphdbOperation, ModelingErrorCode, PromptTemplateSpec, SkillIoContract, SkillMetaRecord, SkillName,
  WorkflowDefinition, WorkflowDiagnostic, WorkflowId, WorkflowNode, WorkflowRecord, WorkflowReference,
  WorkflowReleaseRequest, WorkflowTemplateOptions,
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

function releaseKey(id: WorkflowId, version: string): string {
  return id + '@' + version + '#studio'
}

const baseGuardrail = '已锁定的原文与平台版本目录保持只读。高危操作需要在根会话中显式授权。'
const emptyContract = { inputs: [], outputs: [], params: {} } as const

function derivedTemplate(definition: WorkflowDefinition, supplied?: PromptTemplateSpec): PromptTemplateSpec {
  const id = definition.promptTemplateId ?? definition.workflowId
  return promptTemplateSpecSchema.parse(supplied ?? {
    recordSchemaVersion: 1, source: 'workflow', templateId: id, slashName: normalizeToKebabName(definition.workflowId) || 'workflow',
    label: definition.label, aliases: [], targetKind: 'workflow', targetId: definition.workflowId,
    autoContextBindings: ['workspace-root'],
    userSlots: Object.entries(definition.exposedContract.params).map(([key, type]) => ({
      key, label: key === 'source' ? 'MinerU Markdown' : key,
      type: key === 'featureMdPath' ? 'feature-select' : type === 'path' ? 'file-select' : 'text',
      ...(key === 'source' ? { fileFormats: ['md'] } : {}), required: true,
    })),
    immutableGuardrails: [baseGuardrail],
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
    return Array.from(records.values()).filter(record => record.deleted !== true && (status === undefined || record.status === status))
  }

  /**
   * Loads a specific version independently of its current catalog pointer.
   * @param id - workflow identity.
   * @param version - exact version.
   * @returns the stored definition.
   */
  getVersion(id: WorkflowId, version: string): WorkflowDefinition {
    const extension = this.bundles.get(id)?.definition
    const record = this.workflows.get(id)
    const value = record?.studioReleases?.includes(version) === true ? this.versions.get(releaseKey(id, version))
      : this.versions.get(id + '@' + version) ?? (extension?.version === version ? extension : undefined)
    if (value === undefined) throw projectError('NOT_FOUND', 'Workflow version does not exist', { workflowId: id, version })
    return value
  }

  /**
   * @param id - workflow identity.
   * @returns all stored versions and any live extension release.
   */
  listVersions(id: WorkflowId): readonly WorkflowDefinition[] {
    const released = new Set(this.workflows.get(id)?.studioReleases)
    const result = new Map(Array.from(this.versions.entries()).flatMap(([key, value]) =>
      value.workflowId === id && (!key.endsWith('#studio') || released.has(value.version)) ? [[value.version, value] as const] : []))
    for (const version of released) result.set(version, this.getVersion(id, version))
    const extension = this.bundles.get(id)?.definition
    if (extension !== undefined && !result.has(extension.version)) result.set(extension.version, extension)
    return Array.from(result.values()).sort((a, b) => b.version.localeCompare(a.version, 'en', { numeric: true }))
  }

  /**
   * @param id - dependency being retired.
   * @returns current workflows that retain a direct reference to this dependency.
   */
  getReferences(id: WorkflowId): readonly WorkflowRecord[] {
    return this.list().filter(record => record.workflowId !== id && record.status !== 'archived'
      && this.listVersions(record.workflowId).some(definition => definition.nodes.some(
        node => node.kind === 'subworkflow' && node.reference.workflowId === id)))
  }

  /**
   * @returns IDs of the live custom gate evaluators.
   */
  listEvaluators(): readonly string[] {
    return [...this.evaluators.keys()].sort()
  }

  /**
   * @param id - workflow owning a derived prompt.
   * @returns pointer that makes a staged template visible.
   */
  templateVersion(id: WorkflowId): string | undefined {
    const record = this.workflows.get(id)
    const version = record?.latestPublishedVersion
    return version !== undefined && record?.status !== 'archived' && record?.studioReleases?.includes(version) === true ? version : undefined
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
    return this.list().filter(record => record.status !== 'archived' && this.listVersions(record.workflowId).some(definition =>
      definition.nodes.some(node => node.kind === 'skill' && names.has(node.skillName))))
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
    const walk = (current: WorkflowDefinition, ancestors: readonly WorkflowId[], location: readonly string[]) => {
      if (active.has(current.workflowId)) {
        const path = [...ancestors.slice(ancestors.indexOf(current.workflowId)), current.workflowId]
        issues.push({ severity: 'error', code: MODELING_ERROR_CODES.WORKFLOW_CYCLE_DETECTED,
          message: 'Nested workflow cycle: ' + path.join(' → '), path, nodePath: location })
        return
      }
      const key = current.workflowId + '@' + current.version
      if (done.has(key)) return
      active.add(current.workflowId)
      this.checkGraph(current, [...location, current.workflowId], report, (reference, nodePath) => {
        const target = reference.workflowId === definition.workflowId ? definition : select(reference)
        walk(target, [...ancestors, current.workflowId], nodePath)
        return target
      })
      active.delete(current.workflowId)
      done.add(key)
    }
    walk(definition, [], [])
    return issues
  }

  /**
   * Saves a mutable draft and rejects unresolvable or unsafe graphs.
   * @param definition - proposed graph.
   * @returns the stored draft.
   */
  async saveDraft(definition: WorkflowDefinition): Promise<WorkflowDefinition> {
    return this.change(async () => {
      const draft = this.withReferences({ ...definition, status: 'draft' })
      this.assertValid(draft)
      const key = draft.workflowId + '@' + draft.version
      const current = this.workflows.get(draft.workflowId)
      if (current?.status === 'archived' || this.bundles.has(draft.workflowId)) throw projectError('CONFLICT', 'This workflow cannot be edited')
      if (this.versions.get(key)?.status === 'published' || current?.studioReleases?.includes(draft.version) === true) {
        throw projectError('CONFLICT', 'Published workflow versions are immutable')
      }
      await this.versions.put(key, draft)
      const next = this.record(draft, current?.latestPublishedVersion, draft.version, current?.studioReleases)
      await this.workflows.put(draft.workflowId, next)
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
      const current = this.workflows.get(id)
      if (current?.status === 'archived') throw projectError('CONFLICT', 'Archived workflows cannot be published')
      if (current?.studioReleases?.includes(version) === true) return original
      const published = this.freezeReferenceContracts({ ...original, status: 'published' })
      this.assertValid(published)
      const key = id + '@' + version
      if (original.status !== 'published') await this.versions.put(key, published)
      await this.templates.publishWorkflowTemplate(derivedTemplate(published, this.bundles.get(id)?.template))
      const draftVersion = current?.latestDraftVersion === version ? undefined : current?.latestDraftVersion
      await this.workflows.put(id, this.record(published, version, draftVersion, current?.studioReleases))
      return published
    })
  }

  /**
   * Derives user slots and explicit GraphDB requirements from the authored graph.
   * @param definition - graph being released.
   * @param options - localized user-facing overrides.
   * @returns editable template preview with graph-owned targeting and permissions.
   */
  previewTemplate(definition: WorkflowDefinition, options?: WorkflowTemplateOptions): PromptTemplateSpec {
    const operations = new Set<GraphdbOperation>()
    const forbidden = new Set<GraphdbOperation>()
    const visited = new Set<string>()
    const collect = (graph: WorkflowDefinition) => {
      const key = graph.workflowId + '@' + graph.version
      if (visited.has(key)) return
      visited.add(key)
      for (const node of graph.nodes) {
        if (node.kind === 'hitl' && node.request.kind === 'graphdb-auth') {
          for (const operation of node.request.scope.allowedOps) operations.add(operation)
          for (const operation of node.request.scope.forbiddenOps) forbidden.add(operation)
        }
        if (node.kind === 'subworkflow') collect(this.resolve(node.reference))
      }
    }
    collect(definition)
    const base = derivedTemplate(definition)
    const slots = new Map(base.userSlots.map(slot => [slot.key, slot]))
    for (const artifact of definition.exposedContract.inputs) {
      const key = artifact.replace(/\?$/, '')
      const parameter = key === 'source-markdown' ? 'source' : key === 'chunk-markdown' ? 'featureMdPath' : key
      if (!slots.has(parameter) && identifierSchema.safeParse(parameter).success) {
        slots.set(parameter, {
          key: parameter, label: artifact.replace(/\?$/, ''), required: !artifact.endsWith('?'),
          type: parameter === 'featureMdPath' ? 'feature-select' : parameter === 'source' ? 'file-select' : 'text',
          ...(parameter === 'source' ? { fileFormats: ['md'] } : {}),
        })
      }
    }
    if (operations.size > 0) slots.set('explicitAuth', {
      key: 'explicitAuth', label: '允许发起 GraphDB 授权请求', type: 'auth-confirm', required: true,
    })
    return promptTemplateSpecSchema.parse({
      ...base,
      ...(options === undefined ? {} : { label: options.label, slashName: options.slashName, aliases: options.aliases }),
      userSlots: Array.from(slots.values(), slot => ({ ...slot, ...options?.slotCopy?.[slot.key] })),
      immutableGuardrails: [...new Set([...options?.immutableGuardrails ?? [], ...base.immutableGuardrails])],
      ...(operations.size === 0 ? {} : { requiresExplicitAuth: {
        resourceKind: 'graphdb', operations: [...operations], forbiddenByDefault: [...forbidden].filter(op => !operations.has(op)),
      } }),
    })
  }

  /**
   * Stages the derived template, then commits visibility through the catalog pointer.
   * @param request - candidate graph, SemVer, release notes and template copy.
   * @returns the committed immutable workflow release.
   */
  async publishRelease(request: WorkflowReleaseRequest): Promise<WorkflowDefinition> {
    return this.change(async () => {
      const { definition, version, releaseNotes, template } = request
      const id = definition.workflowId
      const record = this.workflows.get(id)
      if (record?.status === 'archived' || this.bundles.has(id)
        || this.versions.get(id + '@' + version)?.status === 'published' || record?.studioReleases?.includes(version) === true) {
        throw projectError('CONFLICT', 'The workflow or release version cannot be edited', { workflowId: id, version })
      }
      const { promptTemplateId: _sourceTemplate, ...graph } = definition
      const candidate = this.withReferences({ ...graph, status: 'published', version, releaseNotes, promptTemplateId: id })
      this.assertValid(candidate)
      const published = this.freezeReferenceContracts(candidate)
      const derived = this.previewTemplate(published, template)
      await this.templates.publishWorkflowTemplate({ ...derived, workflowVersion: version })
      await this.versions.put(releaseKey(id, version), published)
      const draftVersion = record?.latestDraftVersion
      await this.workflows.put(id, this.record(published, version, draftVersion === version ? undefined : draftVersion,
        [...record?.studioReleases ?? [], version]))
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
      if (existing === undefined || existing.deleted === true) throw projectError('NOT_FOUND', 'Workflow does not exist')
      this.assertUnreferenced(id)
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
      if (existing === undefined || existing.deleted === true) throw projectError('NOT_FOUND', 'Workflow does not exist')
      if (existing.status === 'published' || (existing.status !== 'archived' && existing.latestPublishedVersion !== undefined)) {
        throw projectError('CONFLICT', 'Archive the workflow before deletion')
      }
      this.assertUnreferenced(id)
      for (const [key, definition] of this.versions.entries()) {
        if (definition.workflowId === id && (definition.status !== 'published'
          || (key.endsWith('#studio') && existing.studioReleases?.includes(definition.version) !== true))) await this.versions.delete(key)
      }
      if (existing.latestPublishedVersion === undefined) await this.workflows.delete(id)
      else await this.workflows.put(id, { ...existing, deleted: true })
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
          if (current.status === 'published' && current.latestPublishedVersion === definition.version
            && current.studioReleases?.includes(definition.version) !== true) {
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
    definition: WorkflowDefinition, path: readonly string[], issue: Issue,
    select: (reference: WorkflowReference, path: readonly string[]) => WorkflowDefinition,
  ): void {
    const { order, bodyIds, nodes } = orderWorkflow(definition, (cycle) => {
      issue('Control-flow cycle', [...path, ...cycle], MODELING_ERROR_CODES.WORKFLOW_CYCLE_DETECTED)
    })
    if (nodes.size !== definition.nodes.length || nodes.size === 0) issue('Expected a nonempty graph with unique node IDs', path)
    const ownership = definition.nodes.flatMap(node => node.kind === 'foreach' || node.kind === 'loop' ? [node.bodyNodeId] : [])
    if (new Set(ownership).size !== ownership.length) issue('A body can only belong to one control node', path)
    for (const edge of definition.edges) {
      if (!nodes.has(edge.fromNodeId) || !nodes.has(edge.toNodeId)) issue('Edge refers to a missing stage', [...path, edge.fromNodeId, edge.toNodeId])
      if (bodyIds.has(edge.fromNodeId) || bodyIds.has(edge.toNodeId)) {
        issue('A control-owned body cannot participate in top-level edges', [...path, edge.fromNodeId, edge.toNodeId])
      }
    }
    const seen = new Map<string, ReadonlySet<string>>()
    const contracts = new Map<string, SkillIoContract>()
    for (const node of order) {
      const nodePath = [...path, node.nodeId]
      if (node.kind === 'foreach' || node.kind === 'loop') {
        const body = nodes.get(node.bodyNodeId)
        if (body?.kind !== 'skill' && (node.kind !== 'foreach' || body?.kind !== 'subworkflow')) {
          issue('Invalid control body', nodePath)
        }
      }
      if (node.kind === 'merge') {
        const batch = nodes.get(node.batchNodeId)
        if (batch?.kind !== 'foreach' || batch.mergeRelationDeltas === true
          || !definition.edges.some(edge => edge.fromNodeId === node.batchNodeId && edge.toNodeId === node.nodeId
            && (edge.condition === undefined || edge.condition === 'pass' || edge.condition === 'passed'))) {
          issue('Merge requires a successful ForEach edge and independent aggregation', nodePath)
        }
      }
      const contract = this.nodeContract(node, contracts, select, nodePath, issue)
      if (contract !== undefined) contracts.set(node.nodeId, contract)
      if (bodyIds.has(node.nodeId)) continue
      const incoming = definition.edges.filter(edge => edge.toNodeId === node.nodeId)
      const available = new Set([...definition.exposedContract.inputs.map(input => input.replace(/\?$/, '')),
        ...Object.keys(definition.exposedContract.params)])
      for (const edge of incoming) {
        const upstream = contracts.get(edge.fromNodeId)
        for (const value of seen.get(edge.fromNodeId) ?? []) available.add(value)
        for (const input of contract?.inputs ?? []) {
          const key = input.replace(/\?$/, '')
          if (Object.hasOwn(edge.bindings ?? {}, key) || upstream?.outputs.includes(key) !== true) continue
          const from = upstream.params[key]
          const to = contract?.params[key]
          if (typeof from === 'string' && typeof to === 'string' && from !== to) {
            issue('Edge binding type conflict: ' + key, nodePath)
          }
        }
        for (const [input, output] of Object.entries(edge.bindings ?? {})) {
          const source = seen.get(edge.fromNodeId) ?? new Set()
          const from = upstream?.params[output]
          const to = contract?.params[input]
          if (['exitCode', 'childSessionId', '__proto__', 'constructor', 'prototype'].includes(input)) {
            issue('Edge binding targets a reserved execution field: ' + input, nodePath)
          } else if (!source.has(output)) issue('Edge binding has no declared source: ' + output, nodePath)
          else if (typeof from === 'string' && typeof to === 'string' && from !== to) {
            issue('Edge binding type conflict: ' + output + ' → ' + input, nodePath)
          }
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
    select: (reference: WorkflowReference, path: readonly string[]) => WorkflowDefinition, path: readonly string[], issue: Issue,
  ): SkillIoContract | undefined {
    switch (node.kind) {
      case 'skill': {
        const contract = this.skillContract(node.skillName)
        if (contract === undefined) issue('Native Skill unavailable: ' + node.skillName, path)
        return contract?.ioContract
      }
      case 'subworkflow': {
        try {
          const target = select(node.reference, path).exposedContract
          if (node.reference.kind === 'follow-latest' && node.reference.expectedContract !== undefined) {
            const expected = node.reference.expectedContract
            if (missingInputs(target, new Set(expected.inputs.filter(input => !input.endsWith('?')))).some(input => !input.endsWith('?'))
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
      case 'merge': return { ...emptyContract, outputs: ['requirement_relations.json'] }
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

  private withReferences(definition: WorkflowDefinition): WorkflowDefinition {
    return { ...definition, subWorkflowRefs: definition.nodes.flatMap(node => node.kind === 'subworkflow' ? [node.reference] : []) }
  }

  private assertUnreferenced(id: WorkflowId): void {
    const workflows = this.getReferences(id).map(record => record.workflowId)
    if (workflows.length > 0) throw projectError('CONFLICT', 'Workflow is referenced by another workflow', { workflowId: id, workflows })
  }

  private record(
    definition: WorkflowDefinition, version?: string, draftVersion?: string, studioReleases?: readonly string[],
  ): WorkflowRecord {
    return {
      recordSchemaVersion: 1, workflowId: definition.workflowId, label: definition.label,
      status: version !== undefined && definition.status === 'draft' ? 'published' : definition.status,
      ...(version === undefined ? {} : { latestPublishedVersion: version }), updatedAt: new Date().toISOString(),
      ...(draftVersion === undefined ? {} : { latestDraftVersion: draftVersion }),
      ...(studioReleases === undefined ? {} : { studioReleases }),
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
