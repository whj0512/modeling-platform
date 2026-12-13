/** Owns the persisted scenario catalog and compiles prompts against trusted project inputs. */
import { mkdir, mkdtemp, rename, rm, rmdir } from 'node:fs/promises'
import { createWriteStream } from 'node:fs'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { KvTable } from '@deepseek-ai/dsh-storage-domain'
import { graphdbConfigSchema, promptTemplateSpecSchema } from '@modeling/dsh-modeling-protocol'
import type {
  ModelingRpcResult, PromptTemplateSpec, TemplateAutoContext, TemplateCompileDraft, TemplateFile, TemplateInputUploadQuery, WorkflowId,
} from '@modeling/dsh-modeling-protocol'

import { assertActivePath, managedPath, projectError, workspaceRootPath } from '../projects/path-safety.ts'
import type { ModelingProjectService } from '../projects/project-service.ts'
import type { ProjectVersionStore } from '../projects/version-store.ts'
import { fileStatus } from '../projects/workspace-files.ts'
import { builtinScenarios } from './builtin-scenarios.ts'
import { fileFormat, resolveTemplateContext } from './template-context.ts'

const builtinIds = new Set(builtinScenarios.map(template => template.templateId))
const reservedCommands = new Set(['plan', 'goal', 'compact', 'model', 'permission', 'feedback'])
const uploadRoot = '.modeling/staging/template-inputs'
type Slot = PromptTemplateSpec['userSlots'][number]
type SlotValue = string | readonly string[] | true
type Destination = NonNullable<TemplateAutoContext['graphdbConfig']>
type Compiled = Extract<ModelingRpcResult<'modeling.templates.compilePreview'>, { ok: true }>['value']

function validateScope(template: PromptTemplateSpec, draft: TemplateCompileDraft): void {
  if (template.requiresExplicitAuth !== undefined && draft.slots.explicitAuth !== true) {
    throw projectError('EXPLICIT_AUTH_REQUIRED', 'Explicit GraphDB authorization is required', { templateId: template.templateId })
  }
}

function optionalDefault(slot: Slot, context: TemplateAutoContext) {
  switch (slot.key) {
    case 'sourceDoc': return context.sourceDoc
    case 'mineruMd': return context.mineruMd
    case 'outputTtlPath': return slot.placeholder
    case 'repoUrl': return context.graphdbConfig?.repoUrl
    case 'repoId': return context.graphdbConfig?.repoId
    default: return undefined
  }
}

function validUploadPath(path: string): boolean {
  const parts = path.split('/')
  return path.startsWith(uploadRoot + '/') && parts.length === uploadRoot.split('/').length + 2
    && /^input-[A-Za-z0-9]+$/.test(parts.at(-2) ?? '')
}

async function resolveFile(slot: Slot, value: string, context: TemplateAutoContext): Promise<string> {
  const format = fileFormat(value)
  if (format === undefined || slot.fileFormats?.includes(format) === false) {
    throw projectError('INVALID_INPUT', 'Unsupported file format for template slot', { slot: slot.key })
  }
  const path = managedPath(context.workspaceRoot, value)
  const listed = context.files.some(file => file.path === value)
  if ((!listed && !validUploadPath(value)) || !(await fileStatus(path))?.isFile()) {
    throw projectError('INVALID_INPUT', 'Select an existing workspace file for this slot', { slot: slot.key })
  }
  return path
}

function featureSlot(slot: Slot, values: readonly string[], context: TemplateAutoContext): readonly string[] {
  const choices = context.features.map(feature => slot.key === 'featureDir' ? feature.directory : feature.markdown)
  if (values.some(path => !choices.includes(path)) || new Set(values).size !== values.length) {
    throw projectError('INVALID_INPUT', 'Select published feature entries from the workspace index', { slot: slot.key })
  }
  return values.map(path => managedPath(context.workspaceRoot, path))
}

async function compileSlot(slot: Slot, draft: TemplateCompileDraft, context: TemplateAutoContext): Promise<SlotValue | undefined> {
  if (slot.type === 'auth-confirm') return draft.slots[slot.key] === true ? true : undefined
  const supplied = Object.hasOwn(draft.slots, slot.key) ? draft.slots[slot.key] : optionalDefault(slot, context)
  const value = typeof supplied === 'string' ? supplied.trim() : supplied
  if (value === undefined || value === '' || (Array.isArray(value) && value.length === 0)) {
    if (!slot.required) return undefined
    throw projectError('INVALID_INPUT', 'A required template slot is empty', { slot: slot.key })
  }
  if (slot.type === 'multi-feature' && Array.isArray(value)) {
    const paths = value.filter((part): part is string => typeof part === 'string')
    if (paths.length === value.length) return featureSlot(slot, paths, context)
  }
  if (typeof value !== 'string' || slot.type === 'multi-feature') {
    throw projectError('INVALID_INPUT', 'Invalid template slot type', { slot: slot.key })
  }
  if (slot.type === 'feature-select') return featureSlot(slot, [value], context)[0]
  if (slot.type === 'file-select') return resolveFile(slot, value, context)
  if (slot.key === 'outputTtlPath') {
    assertActivePath(value)
    if (fileFormat(value) !== 'ttl') throw projectError('INVALID_INPUT', 'Expected a project-relative TTL output path', { slot: slot.key })
    return managedPath(context.workspaceRoot, value)
  }
  return value
}

function formatAutoContext(template: PromptTemplateSpec, context: TemplateAutoContext, destination: Destination | undefined) {
  const lines = ['项目根目录：' + JSON.stringify(context.workspaceRoot)]
  const bindings = template.autoContextBindings
  if (bindings.includes('chunks-json') && context.chunksStatus === 'ready') {
    lines.push('条目索引：' + JSON.stringify(join(context.workspaceRoot, 'chunks.json')))
  }
  if (bindings.includes('relations-json') && context.relationsPath !== undefined) {
    lines.push('项目关系：' + JSON.stringify(join(context.workspaceRoot, context.relationsPath)))
  }
  if (bindings.includes('source-doc') && context.sourceDoc !== undefined) {
    lines.push('当前原始文档：' + JSON.stringify(join(context.workspaceRoot, context.sourceDoc)))
  }
  if (bindings.includes('mineru-md') && context.mineruMd !== undefined) {
    lines.push('当前 MinerU Markdown：' + JSON.stringify(join(context.workspaceRoot, context.mineruMd)))
  }
  if (destination !== undefined) lines.push('GraphDB 地址：' + JSON.stringify(destination.repoUrl), '仓库 ID：' + JSON.stringify(destination.repoId))
  return lines
}

function formatTarget(
  template: PromptTemplateSpec, slots: Readonly<Record<string, SlotValue>>,
  context: TemplateAutoContext, destination: Destination | undefined,
) {
  const variant = template.templateId === 'model-graphdb-upload' ? '1.0.0+append-abox'
    : template.templateId === 'model-ontology-infer' ? '1.0.0+run-inference' : undefined
  const version = variant ?? template.workflowVersion
  if (template.targetKind === 'workflow' || variant !== undefined) {
    const { explicitAuth: _confirmation, ...values } = slots
    const input = { ...values, ...destination }
    return [
      '请调用 modeling_run_workflow，以此参数块作为工作流输入。',
      JSON.stringify({
        workflowId: variant === undefined ? template.targetId : 'wf-3',
        workspaceRoot: context.workspaceRoot, input, ...(version === undefined ? {} : { version }),
      }, null, 2),
      ...(variant === undefined ? [] : ['请在根会话审批面板确认范围，由 Host 签发一次性 Token。']),
    ]
  }
  if (template.requiresExplicitAuth === undefined) return [`/${template.targetId}`]
  return [
    `目标 Skill：${template.targetId}。请通过建模工作流向 Root Session 申请授权，取得与本次操作范围匹配的一次性 Token 后执行。`,
    '若授权工作流或 Token 不可用，请停止并报告阻塞项，不得直接调用 Skill、脚本、终端或 HTTP 执行该操作。',
  ]
}

function renderPrompt(template: PromptTemplateSpec, values: Readonly<Record<string, SlotValue>>, context: TemplateAutoContext) {
  const graph = template.autoContextBindings.includes('graphdb-config') || template.requiresExplicitAuth !== undefined
  const destination = graph ? graphdbConfigSchema.safeParse({
    repoUrl: values.repoUrl ?? context.graphdbConfig?.repoUrl, repoId: values.repoId ?? context.graphdbConfig?.repoId,
  }) : undefined
  if (destination?.success === false) throw projectError('INVALID_INPUT', 'Provide a valid GraphDB URL and repository ID')
  if (destination?.data !== undefined) {
    const url = new URL(destination.data.repoUrl)
    if (url.username || url.password || url.search || url.hash || !/^[\p{L}\p{N}_-]+$/u.test(destination.data.repoId)) {
      throw projectError('INVALID_INPUT', 'GraphDB destination must contain a repository ID and a URL without credentials')
    }
  }
  const guardrails = template.immutableGuardrails.map(guardrail => '- ' + guardrail)
  if (template.requiresExplicitAuth !== undefined && destination?.data !== undefined) {
    guardrails.unshift('我明确授权在以下指定范围内执行：' + JSON.stringify({
      ...destination.data,
      allowedOps: template.requiresExplicitAuth.operations, forbiddenOps: template.requiresExplicitAuth.forbiddenByDefault,
    }))
  }
  const body = template.promptBodyTemplate.replace(/{{\s*([\w-]+)\s*}}/g, (_match, key: string) =>
    Object.hasOwn(values, key) ? JSON.stringify(values[key]) : '（未指定）')
  const slotLines = template.userSlots.flatMap((slot) => {
    const value = values[slot.key]
    return slot.type !== 'auth-confirm' && value !== undefined ? [slot.label + '：' + JSON.stringify(value)] : []
  })
  return [
    ...formatTarget(template, values, context, destination?.data),
    '', '自动上下文', ...formatAutoContext(template, context, destination?.data),
    '', '不可变约束', ...guardrails,
    '', '任务目标与槽位', body, ...slotLines, '预期产物', ...template.expectedArtifacts.map(artifact => '- ' + artifact),
  ].join('\n')
}

/** Template persistence, context resolution and deterministic prompt preparation. */
export class ModelingPromptTemplateService {
  private publication = Promise.resolve()
  /**
   * Binds the catalog to its sole Host table and the existing workspace services.
   * @param table - opened templates table.
   * @param projects - canonical project identity and configuration.
   * @param versions - source of local GraphDB drift status.
   * @param defaultGraphdb - plugin default destination.
   * @param extensionTemplates - current workflow extension contributions.
   * @param workflowVersion - current visible release for a staged workflow shortcut.
   */
  constructor(
    private readonly table: Pick<KvTable<string, PromptTemplateSpec>, 'get' | 'entries' | 'put' | 'delete'>,
    private readonly projects: ModelingProjectService,
    private readonly versions: Pick<ProjectVersionStore, 'graphdbSyncStatus'>,
    private readonly defaultGraphdb: Destination,
    private readonly extensionTemplates: () => readonly PromptTemplateSpec[] = () => [],
    private readonly workflowVersion: (id: WorkflowId) => string | undefined = () => undefined,
  ) {}

  /**
   * Seeds the builtin catalog and restores code-owned descriptions on startup.
   * @returns completion after durable writes.
   */
  async seed(): Promise<void> {
    for (const template of builtinScenarios) {
      if (JSON.stringify(this.table.get(template.templateId)) !== JSON.stringify(template)) {
        await this.table.put(template.templateId, template)
      }
    }
  }

  /**
   * Returns the builtin order followed by published workflow shortcuts.
   * @returns current catalog.
   */
  list(): readonly PromptTemplateSpec[] {
    const derived = new Map<string, PromptTemplateSpec>()
    for (const [, spec] of this.table.entries()) {
      if (spec.targetKind !== 'workflow' || spec.source !== 'workflow' || builtinIds.has(spec.templateId)) continue
      const visible = spec.workflowVersion === undefined ? !derived.has(spec.templateId)
        : this.workflowVersion(spec.targetId) === spec.workflowVersion
      if (visible) derived.set(spec.templateId, spec)
    }
    const current = [...builtinScenarios, ...derived.values()]
    for (const entry of this.extensionTemplates()) {
      if (reservedCommands.has(entry.slashName)) continue
      if (current.some(template => template.templateId === entry.templateId || template.slashName === entry.slashName)) continue
      current.push(entry)
    }
    return current
  }

  /**
   * Persists a template supplied by the workflow publication path.
   * @param input - derived template at the storage boundary.
   * @returns completion after durable publication.
   */
  async publishWorkflowTemplate(input: PromptTemplateSpec): Promise<void> {
    const parsed = promptTemplateSpecSchema.safeParse(input)
    if (!parsed.success || parsed.data.source !== 'workflow' || parsed.data.targetKind !== 'workflow') {
      throw projectError('INVALID_INPUT', 'Expected a published workflow template')
    }
    const template = parsed.data
    const publication = this.publication.then(async () => {
      if (builtinIds.has(template.templateId) || reservedCommands.has(template.slashName)
        || this.list().some(item => (item.templateId !== template.templateId && item.slashName === template.slashName)
          || (item.templateId === template.templateId && item.targetId !== template.targetId))
        || this.table.get(template.templateId)?.source === 'builtin') {
        throw projectError('CONFLICT', 'The template ID or slash name is reserved', { templateId: template.templateId })
      }
      const key = template.workflowVersion === undefined ? template.templateId : template.templateId + '@' + template.workflowVersion
      if (JSON.stringify(this.table.get(key)) === JSON.stringify(template)) return
      await this.table.put(key, template)
    })
    this.publication = publication.then(() => {}, () => {})
    await publication
  }

  /**
   * Removes a workflow-owned shortcut from the manual template catalog.
   * @param id - template identity.
   */
  async removeWorkflowTemplate(id: string): Promise<void> {
    const publication = this.publication.then(async () => {
      if (this.table.get(id)?.source === 'workflow') await this.table.delete(id)
    })
    this.publication = publication.then(() => {}, () => {})
    await publication
  }

  /**
   * Resolves the current project, files and local sync state without accessing GraphDB.
   * @param workspaceRoot - workspace directory.
   * @param signal - request cancellation.
   * @returns selectable inputs and project context.
   */
  async resolveAutoContext(workspaceRoot: string, signal: AbortSignal): Promise<TemplateAutoContext> {
    signal.throwIfAborted()
    const project = await this.projects.resolveByWorkspace(workspaceRoot, signal)
    return resolveTemplateContext(project, this.versions.graphdbSyncStatus(project.projectId, signal), this.defaultGraphdb, signal)
  }

  /**
   * Previews the same validated prompt that would be sent from the composer.
   * @param draft - template, workspace and user-provided slot values.
   * @param signal - request cancellation.
   * @returns assembled body and state warnings.
   */
  compilePreview(draft: TemplateCompileDraft, signal: AbortSignal): Promise<Compiled> {
    return this.compile(draft, this.get(draft.templateId), signal)
  }

  /**
   * Prepares a prompt for submission and requires a root Session for privileged scenarios.
   * @param draft - template, workspace and user-provided slot values.
   * @param isRoot - whether the verified Session has no parent.
   * @param signal - request cancellation.
   * @returns assembled body and state warnings.
   */
  async compileAndPreparePrompt(draft: TemplateCompileDraft, isRoot: boolean, signal: AbortSignal): Promise<Compiled> {
    const template = this.get(draft.templateId)
    if (template.requiresExplicitAuth !== undefined && !isRoot) {
      throw projectError('EXPLICIT_AUTH_REQUIRED', 'GraphDB templates require a root Session', { templateId: template.templateId })
    }
    return this.compile(draft, template, signal)
  }

  private async compile(draft: TemplateCompileDraft, template: PromptTemplateSpec, signal: AbortSignal): Promise<Compiled> {
    validateScope(template, draft)
    if (Object.keys(draft.slots).some(key => !template.userSlots.some(slot => slot.key === key))) {
      throw projectError('INVALID_INPUT', 'Unknown template slot', { templateId: template.templateId })
    }
    const context = await this.resolveAutoContext(draft.workspaceRoot, signal)
    const entries = await Promise.all(template.userSlots.map(async slot => [slot.key, await compileSlot(slot, draft, context)] as const))
    signal.throwIfAborted()
    const values = Object.fromEntries(entries.filter((entry): entry is readonly [string, SlotValue] => entry[1] !== undefined))
    const differentRepo = (values.repoUrl !== undefined && values.repoUrl !== context.graphdbConfig?.repoUrl)
      || (values.repoId !== undefined && values.repoId !== context.graphdbConfig?.repoId)
    const checksDrift = ['model-ontology-infer', 'model-relations-query'].includes(template.templateId)
    const hasLocalTtl = context.graphdbStatus === 'never-synced' && context.files.some(file => file.format === 'ttl')
    const warnings = checksDrift && (context.graphdbStatus === 'stale' || differentRepo || hasLocalTtl) ? ['graphdb-stale'] : []
    return { prompt: renderPrompt(template, values, context), warnings }
  }

  /**
   * Streams a selected input into a new protected staging entry.
   * @param query - template slot and workspace addressing.
   * @param body - authenticated raw request body.
   * @param signal - request and route cancellation.
   * @returns staged file for the selected slot.
   */
  async uploadInput(query: TemplateInputUploadQuery, body: ReadableStream<Uint8Array>, signal: AbortSignal): Promise<TemplateFile> {
    const slot = this.get(query.templateId).userSlots.find(slot => slot.key === query.slotKey)
    const format = fileFormat(query.filename)
    if (slot?.type !== 'file-select' || format === undefined || slot.fileFormats?.includes(format) === false) {
      throw projectError('INVALID_INPUT', 'Invalid template upload slot or file format', { slot: query.slotKey })
    }
    const root = workspaceRootPath(query.workspaceRoot)
    const directory = managedPath(root, uploadRoot)
    signal.throwIfAborted()
    await mkdir(directory, { recursive: true, mode: 0o700 })
    const staging = await mkdtemp(join(managedPath(root, uploadRoot), 'input-'))
    const temporary = join(staging, '.upload')
    let committed = false
    try {
      await pipeline(Readable.fromWeb(body), createWriteStream(temporary, { flags: 'wx', mode: 0o600 }), { signal })
      if (!(await fileStatus(temporary))?.size) throw projectError('INVALID_INPUT', 'Uploaded input is empty')
      signal.throwIfAborted()
      await rename(temporary, join(staging, query.filename))
      committed = true
      const name = staging.slice(directory.length + 1)
      return { path: `${uploadRoot}/${name}/${query.filename}`, format }
    } finally {
      if (!committed) {
        await rm(temporary, { force: true })
        await rmdir(staging)
      }
    }
  }

  private get(templateId: string): PromptTemplateSpec {
    const template = this.list().find(item => item.templateId === templateId)
    if (template === undefined) throw projectError('NOT_FOUND', 'Prompt template not found', { templateId })
    return template
  }
}
