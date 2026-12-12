/** Adapts the workflow engine to native Harness child Sessions and project operations. */
import { execFile } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import type { Context } from '@deepseek-ai/cordis'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import type { SubagentRunEndInfo } from '@deepseek-ai/dsh-subagent'
import {
  assertNever, baselineIdSchema, graphdbConfigSchema, jsonValueSchema, MODELING_ERROR_CODES, relativePathSchema, snapshotIdSchema,
} from '@modeling/dsh-modeling-protocol'
import type { GraphdbOperation, HitlScope, ProjectId, SkillIoContract, SkillName, WorkflowNode } from '@modeling/dsh-modeling-protocol'
import { z } from 'zod'

import { managedPath, projectError } from '../projects/path-safety.ts'
import type { ModelingProjectService } from '../projects/project-service.ts'
import type { ProjectVersionStore } from '../projects/version-store.ts'
import type { ModelingWorkspaceGuard } from '../projects/workspace-guard.ts'
import { activeFiles, fileStatus, privateWrite, readDirectory } from '../projects/workspace-files.ts'
import { itemizerEntryPath, readChunks } from '../templates/template-context.ts'
import { runAuthorizedGraphdb } from '../tools/graphdb-guard-hook.ts'
import type { GateContext, GateEvaluation } from './gate-evaluator.ts'
import type { ModelingHitlAuthorization } from './hitl-auth.ts'
import type { WorkflowRuntime, WorkflowSkillResult, WorkflowStageContext } from './workflow-engine.ts'

type Scope = Extract<HitlScope, { kind: 'graphdb-auth' }>['scope']
type Values = WorkflowStageContext['values']
type Skill = Extract<WorkflowNode, { kind: 'skill' }>
type ReadOnlyTools = Pick<Context['tools'], 'schemas' | 'restrict'>
const python = promisify(execFile)
const pythonEnv: NodeJS.ProcessEnv = { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' }
const readOnlyTools = /^(?:read|view|grep|glob|search|list)(?:_|$)/
const noDelegation = new Set(['subagent', 'subagent_fork', 'subagent_control', 'modeling_run_workflow', 'ask_user_question'])
const shellOutcome = z.object({ kind: z.literal('foreground'), exitCode: z.int(), timedOut: z.literal(false), aborted: z.literal(false) })
const pythonFailureSchema = z.object({ stdout: z.string().optional(), stderr: z.string().optional() })
const itemizerChunksSchema = z.object({
  chunks: z.array(z.object({
    chunk_id: z.string().min(1).optional(),
    chunk_type: z.string(),
    title: z.string().trim().min(1),
    canonical_function_name: z.string().trim().min(1).nullish(),
    parent_requirement: z.string().trim().min(1).nullish(),
    source_relative_path: relativePathSchema.nullish(),
    source_sections: z.array(z.object({
      section_id: z.string().optional(),
      title: z.string().optional(),
    })).optional(),
  })),
  project_relation_seed: z.object({
    inclusion_edges: z.array(z.object({
      from: z.string().optional(),
    })).optional(),
  }).nullish(),
})

function pythonDetail(error: unknown): string {
  const parsed = pythonFailureSchema.safeParse(error)
  if (parsed.success) {
    const text = [parsed.data.stderr, parsed.data.stdout].filter(Boolean).join('\n').trim()
    if (text !== '') return text.slice(-1500)
  }
  return error instanceof Error ? error.message : 'Python script failed'
}

function sanitizeSegment(value: string): string {
  return value.replaceAll('/', '\uff0f').replaceAll('\\', '\uff3c').replace(/[:*?"<>|]/g, ' ').trim().replace(/\.+$/, '')
}

function rootContextFile(chunk: z.infer<typeof itemizerChunksSchema>['chunks'][number]): string | undefined {
  const first = chunk.source_sections?.[0]
  const section = sanitizeSegment(first?.section_id ?? '')
  const title = sanitizeSegment(first?.title ?? chunk.title)
  const stem = section !== '' ? section + title : title
  return relativePathSchema.safeParse(stem + '.md').data
}

function needsParentRelationFix(data: z.infer<typeof itemizerChunksSchema>): boolean {
  const functional = data.chunks.filter(chunk => chunk.chunk_type === 'functional_requirement')
  if (functional.length === 0 || functional.some(chunk => chunk.parent_requirement != null)) return false
  const parentName = data.project_relation_seed?.inclusion_edges?.[0]?.from?.trim() ?? ''
  if (parentName === '') return false
  const names = new Set(functional.map(chunk => chunk.canonical_function_name).filter((value): value is string => value != null))
  return !names.has(parentName)
}

function graphdbDestination(value: Pick<Scope, 'repoUrl' | 'repoId'>) {
  const url = new URL(value.repoUrl)
  if (url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '' || !/^[a-zA-Z0-9_-]+$/.test(value.repoId)) {
    throw projectError('INVALID_INPUT', 'Invalid GraphDB base address or repository name')
  }
  return url
}

function featureDirectory(values: Values): string | undefined {
  if (typeof values.featureDir === 'string' && values.featureDir !== '.') return relativePathSchema.parse(values.featureDir)
  const markdown = values.featureMdPath
  if (typeof markdown !== 'string') return undefined
  const directory = dirname(relativePathSchema.parse(markdown)).replaceAll('\\', '/')
  return directory === '.' ? undefined : relativePathSchema.parse(directory)
}

function artifactMatches(output: string, relative: string): boolean {
  if (output === 'chunk-markdown') return relative.endsWith('.md')
  if (output === 'abox-ttl' || output === 'relations-ttl') return relative.endsWith('.ttl')
  if (output === 'relations-json') return relative.endsWith('.json')
  if (output === 'test-cases') return /(?:test.?case|测试用例)/i.test(relative)
  if (output.includes('*')) {
    const [prefix, suffix] = output.split('*')
    return prefix !== undefined && suffix !== undefined && relative.startsWith(prefix) && relative.endsWith(suffix)
  }
  return output === relative
}

function artifactBindings(contract: SkillIoContract | undefined, paths: readonly string[], directory?: string): Values {
  return Object.fromEntries((contract?.outputs ?? []).flatMap((output) => {
    const matches = paths.filter(relative => artifactMatches(output,
      directory === undefined ? relative : relative.slice(directory.length + 1)))
    const first = matches[0]
    return first === undefined ? [] : [[output, matches.length === 1 ? first : matches]]
  }))
}

function outputText(blocks: SubagentRunEndInfo['lastAssistantMessage']): string {
  return (blocks ?? []).map(block => block.type === 'text' ? block.text : '').filter(Boolean).join('\n')
}

/** Native adapters bound to the owning Host scope. */
export class HarnessWorkflowRuntime implements WorkflowRuntime {
  private readonly retained = new Map<SessionId, Promise<AgentHandle>>()
  private readonly children = new Map<SessionId, boolean>()
  private readonly childOwners = new Map<SessionId, SessionId>()
  private readonly exitCodes = new Map<SessionId, number>()
  private readonly nativeActive = new Map<SessionId, SessionId | undefined>()
  private readonly continuations = new Map<SessionId, (result: SubagentRunEndInfo) => void>()

  /**
   * Connects execution to the plugin's Harness and modeling services.
   * @param ctx - live Host composition.
   * @param projects - durable project records.
   * @param versions - project snapshots and baseline archive.
   * @param workspaceGuard - scoped baseline operations.
   * @param authorization - private GraphDB grants.
   * @param destination - default project GraphDB configuration.
   * @param lookup - current Skill security and I/O metadata.
   * @param hostLimit - live capacity configured for the native Host profile.
   */
  constructor(
    private readonly ctx: Context,
    private readonly projects: ModelingProjectService,
    private readonly versions: ProjectVersionStore,
    private readonly workspaceGuard: ModelingWorkspaceGuard,
    private readonly authorization: ModelingHitlAuthorization,
    private readonly destination: Pick<Scope, 'repoUrl' | 'repoId'>,
    private readonly lookup: (name: SkillName) => { readonly securityLevel: string; readonly ioContract: SkillIoContract } | undefined,
    private readonly hostLimit: () => number,
  ) {}

  /**
   * Connects child lifecycle observation and restrictions to the plugin lifetime.
   * @param refresh - queue refresh after native capacity changes.
   */
  bind(refresh: () => void): void {
    this.ctx.effect(() => this.ctx.tools.guard(({ agent, arguments: args }) => {
      if (agent === undefined || !this.children.has(agent.id) || typeof args !== 'object' || args === null) return undefined
      if ('sandbox_permissions' in args || 'sandboxPermissions' in args || 'run_in_background' in args && args.run_in_background === true) {
        return '[' + MODELING_ERROR_CODES.AUTHORIZATION_REQUIRED + '] Workflow children cannot escalate or detach operations.'
      }
      return undefined
    }), 'modeling-workflows: child tool authorization')
    this.ctx.effect(() => this.ctx.on('tools/result', (execution, result) => {
      const childId = execution.agent?.id
      if (childId === undefined || execution.name !== 'bash' || !this.children.has(childId)) return undefined
      const parsed = shellOutcome.safeParse(result.value)
      if (parsed.success) this.exitCodes.set(childId, parsed.data.exitCode)
      else this.exitCodes.delete(childId)
      return undefined
    }), 'modeling-workflows: native command exit code')
    this.ctx.effect(() => this.ctx.on('agent/created', ({ agent }) => {
      const readOnly = this.children.get(agent.id)
      if (readOnly === undefined) return
      this.restrict(agent.ctx.tools, agent, readOnly)
      return undefined
    }), 'modeling-workflows: child tool limits')
    this.ctx.effect(() => this.ctx.on('subagent/start', ({ id }) => {
      let parent = this.ctx.agents.get(id)?.session.header.parentSession
      let root = parent
      while (parent !== undefined) {
        root = parent
        parent = this.ctx.agents.get(parent)?.session.header.parentSession
      }
      this.nativeActive.set(id, root)
    }), 'modeling-workflows: active native children')
    this.ctx.effect(() => this.ctx.on('subagent/end', (result) => {
      this.nativeActive.delete(result.id)
      this.continuations.get(result.id)?.(result)
      refresh()
    }), 'modeling-workflows: native child settlement')
  }

  /** Releases any Root Session Agents resumed by this plugin. */
  async close(): Promise<void> {
    await Promise.allSettled([...this.retained.values()].map(async pending => (await pending).dispose()))
    this.retained.clear()
  }

  /**
   * Reads current native admission headroom with one slot reserved when possible.
   * @param sessionId - Root Session owning the activation tree.
   * @returns available workflow admissions.
   */
  hostSlots(sessionId: string): number {
    const limit = this.hostLimit()
    const reserve = limit > 1 ? 1 : 0
    const active = new Set<SessionId>()
    for (const [id, parent] of this.nativeActive) {
      if (parent === undefined || parent === sessionId) active.add(id)
    }
    for (const [id, parent] of this.childOwners) {
      if (parent === sessionId) active.add(id)
    }
    return Math.max(0, limit - reserve - active.size)
  }

  /**
   * Loads and delegates a Skill using the original native package.
   * @param node - Skill node.
   * @param context - scoped project execution.
   * @param onChild - records the published child id.
   * @returns observed artifact files and native assistant summary.
   */
  async executeSkill(node: Skill, context: WorkflowStageContext, onChild: (id: string) => Promise<void>): Promise<WorkflowSkillResult> {
    const childId = SessionId('modeling-' + randomBytes(16).toString('hex'))
    this.childOwners.set(childId, SessionId(context.run.sessionId))
    try {
      const metadata = this.lookup(node.skillName)
      if (metadata?.securityLevel === 'privileged-auth') throw projectError('AUTHORIZATION_REQUIRED', 'Privileged Skills require a Host operation adapter')
      const definition = await this.ctx.skills.get(node.skillName, { signal: context.signal })
      if (definition === undefined) throw projectError('NOT_FOUND', 'Native Skill could not be loaded', { skillName: node.skillName })
      const parent = await this.parent(context)
      const values = this.inputs(context)
      const directory = featureDirectory(values)
      const root = context.project.workspaceRoot
      const queryArtifacts = node.skillName === 'relations-query' ? await this.queryRelations(context) : []
      const preparedDslMap = node.skillName === 'requirement-dsl-alignment' ? await this.prepareDslMap(context) : undefined
      const dslMapBuilder = node.skillName === 'requirement-dsl-alignment'
        ? await this.optionalScript('requirement-analysis-pipeline', 'build_dsl_map.py', context.signal) : undefined
      const inputPaths = Object.fromEntries(Object.entries(values).flatMap(([key, value]) => {
        if (!['source', 'mineruMd', 'sourceDoc', 'featureMdPath', 'featureDir', 'ttlPath', 'chunksJson', 'relationsJson'].includes(key)
          || typeof value !== 'string' || value === '.') return []
        return [[key, managedPath(root, value)]]
      }))
      const itemizationInput = node.skillName === 'requirement-chunk-segment' ? inputPaths.sourceDoc
        : node.skillName === 'requirement-chunk-extract' ? inputPaths.mineruMd ?? inputPaths.source : undefined
      const stageHints: string[] = []
      if (node.skillName === 'requirement-dsl-alignment') {
        if (preparedDslMap !== undefined) {
          stageHints.push('The Host deterministically prepared requirement_dsl_map.json at: ' + managedPath(root, preparedDslMap))
        }
        if (dslMapBuilder !== undefined) {
          stageHints.push('If you edit any DSL file, re-run this script before alignment_runner.py to refresh requirement_dsl_map.json: ' + dslMapBuilder)
        }
        stageHints.push('Run scripts/alignment_runner.py in formal mode with --source, --requirements, and --dsl-map. Never hand-write alignment_result.json if dsl_checker.py fails.')
      }
      if (node.skillName === 'requirement-to-testcase') {
        stageHints.push('Run scripts/main.py in formal mode with --source, --requirements, --dsl-map, and --alignment-result, and verify testcase/selfcheck_report.json has execution_mode="formal" and failed=[].')
      }
      const before = await this.artifacts(context, metadata?.ioContract)
      const prompt = [
        'Run the assigned native modeling Skill and use its existing scripts. Work only within the supplied project.',
        'Original documents, locked entries and .modeling are read-only. Do not contact GraphDB for writes or inference, request permissions, or delegate.',
        'When checking model quality, keep the original diagnostics and do not alter the validator to pass a gate.',
        'Workspace: ' + root,
        'Feature output directory: ' + (directory === undefined ? root : managedPath(root, directory)),
        'Resource base: ' + JSON.stringify(definition.resourceBase ?? null),
        'Input values: ' + JSON.stringify(values),
        'Resolved input paths: ' + JSON.stringify(inputPaths),
        ...(itemizationInput === undefined ? [] : ['Use this file as the primary input for this stage: ' + itemizationInput]),
        'Declared outputs: ' + JSON.stringify(metadata?.ioContract.outputs ?? []),
        ...stageHints,
        ...(queryArtifacts.length === 0 ? [] : [
          'The Host already ran the native read-only query. Review and summarize these reports: ' + queryArtifacts.join(', '),
        ]),
        '<skill_content>\n' + definition.content + '\n</skill_content>',
      ].join('\n')
      this.children.set(childId, metadata?.securityLevel === 'read-only')
      const activation = await this.ctx.subagents.startActivation({
        provider: 'spawn', label: node.label, delivery: 'caller', childId, signal: context.signal,
        request: { parent, cwd: root, prompt: [{ type: 'text', text: prompt }], maxDepth: 1 },
      })
      const abort = () => { void activation.dispose().catch((error: unknown) => { this.ctx.logger.error(error) }) }
      context.signal.addEventListener('abort', abort, { once: true })
      try {
        if (context.signal.aborted) abort()
        await onChild(activation.childId)
        const result = await activation.result
        context.signal.throwIfAborted()
        if (result.stopReason !== 'completed') throw projectError('WORKFLOW_BLOCKED', 'Native child ended with ' + result.stopReason)
        const after = await this.artifacts(context, metadata?.ioContract)
        const freshPaths = [...new Set([...queryArtifacts, ...[...after]
          .filter(([path, signature]) => before.get(path) !== signature).map(([path]) => path)])]
        if (metadata?.ioContract.outputs.some(path => path.endsWith('.json')) === true
          && metadata.ioContract.outputs.every(path => !freshPaths.some(produced => produced.endsWith('/' + path) || produced === path))) {
          throw projectError('WORKFLOW_BLOCKED', 'The Skill did not produce a fresh declared JSON artifact', { skillName: node.skillName })
        }
        const paths = [...new Set([...(preparedDslMap === undefined ? [] : [preparedDslMap]), ...freshPaths])]
        const ttls = paths.filter(path => path.endsWith('.ttl'))
        const ttlPath = ttls.length === 1 ? ttls[0] : undefined
        const exitCode = this.exitCodes.get(childId)
        const bindings = { ...artifactBindings(metadata?.ioContract, paths, directory), ...(ttlPath === undefined ? {} : { ttlPath }) }
        return {
          summary: outputText(result.output), childSessionId: activation.childId, artifactPaths: paths,
          ...(Object.keys(bindings).length === 0 ? {} : { bindings }),
          ...(exitCode === undefined ? {} : { exitCode }),
        }
      } finally {
        context.signal.removeEventListener('abort', abort)
        await activation.dispose()
      }
    } finally {
      this.children.delete(childId)
      this.childOwners.delete(childId)
      this.exitCodes.delete(childId)
    }
  }

  /**
   * Sends a repair task to the same durable upstream child Session.
   * @param childSessionId - upstream native child id.
   * @param message - gate diagnosis and repair request.
   * @param context - owning project and Root Session.
   * @returns the settled repair turn.
   */
  async challenge(childSessionId: string, message: string, context: WorkflowStageContext): Promise<WorkflowSkillResult> {
    const id = SessionId(childSessionId)
    this.childOwners.set(id, SessionId(context.run.sessionId))
    try {
      const parent = await this.parent(context)
      const children = await this.ctx.subagents.listChildren(parent.id, context.signal)
      if (children.every(child => child.id !== id)) throw projectError('INVALID_WORKFLOW', 'Repair target is outside the Root Session')
      this.children.set(id, false)
      const { promise, resolve } = Promise.withResolvers<SubagentRunEndInfo>()
      this.continuations.set(id, resolve)
      const abort = () => { this.ctx.subagents.interrupt(id, { kind: 'ancestor', agent: parent }) }
      context.signal.addEventListener('abort', abort, { once: true })
      try {
        await this.ctx.subagents.sendMessage(parent, id, [{ type: 'text', text: message }], { signal: context.signal })
        const result = await promise
        context.signal.throwIfAborted()
        if (result.stopReason !== 'completed') throw projectError('WORKFLOW_BLOCKED', 'The repair child ended with ' + result.stopReason)
        const exitCode = this.exitCodes.get(id)
        return {
          summary: outputText(result.lastAssistantMessage), childSessionId, artifactPaths: [],
          ...(exitCode === undefined ? {} : { exitCode }),
        }
      } finally {
        context.signal.removeEventListener('abort', abort)
        this.continuations.delete(id)
      }
    } finally {
      this.children.delete(id)
      this.childOwners.delete(id)
      this.exitCodes.delete(id)
    }
  }

  /**
   * Reads batch items from values or the native itemizer index.
   * @param binding - value key or declared JSON artifact selector.
   * @param context - project checkpoint.
   * @returns stable batch keys with their isolated values.
   */
  async batchItems(binding: string, context: WorkflowStageContext) {
    const root = context.project.workspaceRoot
    if (binding === 'chunks.json#chunks') {
      const index = await readChunks(root, context.signal)
      if (index.chunks === undefined) throw projectError('INVALID_WORKFLOW', 'Valid chunks.json is required')
      return index.chunks.filter(chunk => chunk.chunk_type === 'functional_requirement').map((chunk) => {
        const path = itemizerEntryPath(chunk)
        if (path === undefined) throw projectError('INVALID_WORKFLOW', 'Functional requirement is missing its entry path', { title: chunk.title })
        const values = { featureMdPath: path }
        return { key: path, values: { ...values, featureDir: featureDirectory(values) ?? '.' } }
      })
    }
    const [path, property] = binding.split('#')
    const json = path === undefined || property === undefined ? context.values[binding]
      : jsonValueSchema.parse(JSON.parse(await readFile(managedPath(root, path), { encoding: 'utf8', signal: context.signal })))
    const input = property === undefined ? json
      : typeof json === 'object' && json !== null && !Array.isArray(json) && Object.hasOwn(json, property) ? json[property] : undefined
    if (!Array.isArray(input)) throw projectError('INVALID_WORKFLOW', 'Batch input did not resolve to an array')
    return input.map((item, index) => ({
      key: typeof item === 'string' ? item : String(index + 1),
      values: item !== null && typeof item === 'object' && !Array.isArray(item) ? item : { item },
    }))
  }

  /**
   * Serially merges selected deltas through the native pipeline's existing script.
   * @param items - completed batch values.
   * @param context - owning project.
   */
  async merge(items: readonly Values[], context: WorkflowStageContext): Promise<void> {
    const root = context.project.workspaceRoot
    const deltas = items.flatMap((values) => {
      const dir = featureDirectory(values)
      return ['--delta', managedPath(root, dir === undefined ? 'relation_delta.json' : dir + '/relation_delta.json')]
    })
    await this.projects.run(context.run.projectId, context.signal, async (signal) => {
      if (this.projects.partitionOf(context.run.projectId, 'requirement_relations.json') === 'readonly-baseline') {
        throw projectError('ORIGINAL_BASELINE_IMMUTABLE', 'Cannot merge into a read-only baseline')
      }
      const path = await this.script('requirement-analysis-pipeline', 'merge_relation_deltas.py', signal)
      await python('python', [path, root, ...deltas, '--write'], { cwd: root, signal, windowsHide: true, env: pythonEnv })
    })
  }

  /**
   * Deterministically builds requirement_dsl_map.json before alignment when requirements.json is present.
   * @param context - scoped feature execution context.
   * @returns workspace-relative path to requirement_dsl_map.json if generated.
   */
  async prepareDslMap(context: WorkflowStageContext): Promise<string | undefined> {
    const root = context.project.workspaceRoot
    const directory = featureDirectory(this.inputs(context))
    const requirementsRel = directory === undefined ? 'requirements.json' : directory + '/requirements.json'
    if (!(await fileStatus(managedPath(root, requirementsRel)))?.isFile()) return undefined
    const dslMapRel = directory === undefined ? 'requirement_dsl_map.json' : directory + '/requirement_dsl_map.json'
    const targetDir = directory === undefined ? root : managedPath(root, directory)
    const script = await this.script('requirement-analysis-pipeline', 'build_dsl_map.py', context.signal)
    await this.projects.run(context.run.projectId, context.signal, async (signal) => {
      if (this.projects.partitionOf(context.run.projectId, dslMapRel) === 'readonly-baseline') {
        throw projectError('ORIGINAL_BASELINE_IMMUTABLE', 'Cannot write requirement_dsl_map.json over a read-only baseline')
      }
      try {
        await python('python', [script, targetDir], { cwd: root, signal, windowsHide: true, env: pythonEnv })
      } catch (error) {
        if (signal.aborted) throw error
        throw projectError('WORKFLOW_BLOCKED', 'DSL map aggregation failed: ' + pythonDetail(error), { script: 'build_dsl_map.py' })
      }
    })
    return dslMapRel
  }

  /**
   * Runs the native itemizer chunks validator without reimplementing domain checks.
   * @param context - workspace and cancellation signal.
   * @returns pass/block decision with validator diagnostics.
   */
  async validateChunksGate(context: GateContext): Promise<GateEvaluation> {
    const artifactPath = context.artifactDirectory === undefined ? 'chunks.json' : context.artifactDirectory + '/chunks.json'
    const script = await this.script('requirement-itemizer', 'validate_chunks.py', context.signal)
    const target = managedPath(context.root, artifactPath)
    try {
      await python('python', [script, target], { cwd: context.root, signal: context.signal, windowsHide: true, env: pythonEnv })
      return { passed: true, details: { artifactPath } }
    } catch (error) {
      if (context.signal.aborted) throw error
      const detail = pythonDetail(error)
      const lines = detail.split(/\r?\n/).map(line => line.trim())
        .filter(line => line.startsWith('- ') || line.startsWith('[ERROR]') || line.startsWith('[FAIL]'))
      const blockers = (lines.length > 0 ? lines : [detail]).slice(0, 100)
      return { passed: false, details: { artifactPath, blockers, blockerCount: blockers.length } }
    }
  }

  /**
   * Materializes extracted flat chunks through native itemizer scripts and seals the baseline.
   * @param context - approved itemization checkpoint.
   * @returns materialized deliverable paths rooted at the workspace.
   */
  async lockItemization(context: WorkflowStageContext): Promise<readonly string[]> {
    const project = this.projects.get(context.run.projectId)
    if (project.activeBaselineId !== null) throw projectError('CONFLICT', 'Prepare a staged baseline before replacing locked originals')
    const root = project.workspaceRoot
    const initial = await readChunks(root, context.signal)
    if (initial.chunks === undefined) throw projectError('INVALID_WORKFLOW', 'Valid chunks.json is required before locking original entries')
    const materialized = await this.materializeItemization(project.projectId, root, context.signal)
    const index = await readChunks(root, context.signal)
    if (index.chunks === undefined) throw projectError('INVALID_WORKFLOW', 'Valid chunks.json is required before locking original entries')
    const entries = index.chunks.filter(chunk => chunk.chunk_type === 'functional_requirement').map((chunk) => {
      const path = itemizerEntryPath(chunk)
      if (path === undefined) throw projectError('INVALID_WORKFLOW', 'An approved item has no extracted Markdown path')
      return path
    })
    if (entries.length === 0) throw projectError('INVALID_WORKFLOW', 'No functional requirement entries were found to lock')
    const input = this.inputs(context)
    const selected = [...new Set([input.source, input.sourceDoc, input.mineruMd].filter((value): value is string =>
      typeof value === 'string' && /\.(md|pdf|docx)$/i.test(value)))]
    const originals = await Promise.all(selected.map(path => this.materializeSource(path, context)))
    const originalSet = new Set(originals)
    const rootContexts: string[] = []
    for (const chunk of materialized.chunks) {
      if (chunk.chunk_type === 'functional_requirement') continue
      const candidate = rootContextFile(chunk)
      if (candidate === undefined || originalSet.has(candidate)) continue
      if ((await fileStatus(managedPath(root, candidate)))?.isFile() === true) rootContexts.push(candidate)
    }
    const paths = [...new Set([...project.readonlyBaselinePaths, ...originals, ...rootContexts, ...entries])]
    const id = baselineIdSchema.parse('baseline-' + context.run.runId)
    await this.workspaceGuard.withItemizationWriteLease(project.projectId, () =>
      this.versions.archiveBaseline(project.projectId, id, paths, context.signal, originals))
    await this.snapshot('baseline-locked', context)
    const hasRelations = (await fileStatus(managedPath(root, 'requirement_relations.json')))?.isFile() === true
    return [...new Set([
      'chunks.json', ...(hasRelations ? ['requirement_relations.json'] : []), ...rootContexts, ...entries,
    ])]
  }

  /**
   * Captures a workflow-provenanced project or feature snapshot.
   * @param trigger - checkpoint reason.
   * @param context - owning stage and feature.
   * @returns the committed snapshot identifier.
   */
  async snapshot(trigger: Parameters<WorkflowRuntime['snapshot']>[0], context: WorkflowStageContext): Promise<string> {
    const run = context.run
    const featureDir = featureDirectory(this.inputs(context))
    const committed = await this.versions.createSnapshot(run.projectId, trigger, featureDir === undefined
      ? { kind: 'project' } : { kind: 'feature', featureDir }, context.signal, {
      runId: run.runId, workflowId: run.workflowId, workflowVersion: run.workflowVersion, sessionId: run.sessionId,
    })
    return committed.snapshotId
  }

  /**
   * Resolves the exact project repository displayed in its approval.
   * @param context - workflow project.
   * @returns project destination or the configured default.
   */
  graphdbScope(context: WorkflowStageContext): Pick<Scope, 'repoUrl' | 'repoId'> {
    const fallback = this.projects.get(context.run.projectId).graphdbConfig ?? this.destination
    const scope = graphdbConfigSchema.parse({
      repoUrl: context.values.repoUrl ?? fallback.repoUrl, repoId: context.values.repoId ?? fallback.repoId,
    })
    graphdbDestination(scope)
    return scope
  }

  /**
   * Executes only the Host operation protected by the one-use capability.
   * @param operation - supported GraphDB operation.
   * @param scope - exact approved destination.
   * @param token - Host capability.
   * @param context - current project state.
   * @returns operation outcome.
   */
  async graphdb(operation: GraphdbOperation, scope: Scope, token: string, context: WorkflowStageContext): Promise<WorkflowSkillResult> {
    const { repoUrl, repoId } = scope
    return runAuthorizedGraphdb(this.authorization, token, {
      runId: context.run.runId, repoUrl, repoId, operationScope: operation,
    }, async () => {
      switch (operation) {
        case 'append-abox': return this.appendAbox(scope, context)
        case 'run-inference': {
          const destination = graphdbDestination(scope)
          const script = await this.script('relation-inference', 'run_inference.py', context.signal)
          const args = [script, '--graphdb-url', destination.href, '--repo', repoId]
          const { stdout } = await python('python', args, {
            cwd: context.project.workspaceRoot, signal: context.signal, windowsHide: true, env: pythonEnv,
          })
          return { summary: stdout.slice(-2000), artifactPaths: [], exitCode: 0 }
        }
        case 'clear-repo':
        case 'overwrite-schema': throw projectError('AUTHORIZATION_REQUIRED', 'This workflow has no adapter for this GraphDB operation')
        default: return assertNever(operation)
      }
    })
  }

  private async appendAbox(scope: Scope, context: WorkflowStageContext): Promise<WorkflowSkillResult> {
    const root = context.project.workspaceRoot
    const project = this.projects.get(context.run.projectId)
    const relative = relativePathSchema.safeParse(context.values.ttlPath).data
    const boundSnapshot = snapshotIdSchema.safeParse(context.values.ttlSnapshotId).data ?? project.latestSnapshotId
    if (relative === undefined || !relative.endsWith('.ttl') || boundSnapshot === undefined) {
      throw projectError('INVALID_WORKFLOW', 'A current snapshot and an unambiguous ABox TTL are required')
    }
    const bytes = await readFile(managedPath(root, relative), { signal: context.signal })
    const ttlSha256 = createHash('sha256').update(bytes).digest('hex')
    const snapshots = await this.versions.listSnapshots(project.projectId, undefined, context.signal)
    const snapshot = snapshots.find(value => value.snapshotId === boundSnapshot)
    if (snapshot?.trigger !== 'ttl-generated' || snapshot.files[relative]?.sha256 !== ttlSha256) {
      throw projectError('INVALID_WORKFLOW', 'ABox differs from its generated snapshot')
    }
    const url = graphdbDestination(scope)
    url.pathname = url.pathname.replace(/\/$/, '') + '/repositories/' + encodeURIComponent(scope.repoId) + '/statements'
    const response = await globalThis.fetch(url, {
      method: 'POST', redirect: 'error', signal: context.signal, headers: { 'content-type': 'text/turtle' }, body: new Uint8Array(bytes),
    })
    await response.body?.cancel()
    if (!response.ok) throw projectError('WORKFLOW_BLOCKED', 'GraphDB rejected ABox append', { status: String(response.status) })
    await this.projects.recordGraphdbSync(project.projectId, {
      recordSchemaVersion: 1, snapshotId: snapshot.snapshotId, ttlSha256, ttlPath: relative,
      repoUrl: scope.repoUrl, repoId: scope.repoId, syncedAt: new Date().toISOString(),
    }, context.signal)
    return { summary: 'ABox appended', artifactPaths: [relative], exitCode: 0 }
  }

  private async queryRelations(context: WorkflowStageContext): Promise<readonly string[]> {
    const root = context.project.workspaceRoot
    const scope = this.graphdbScope(context)
    const script = await this.script('relations-query', 'query_relations.py', context.signal)
    const directory = await mkdtemp(join(tmpdir(), 'modeling-query-'))
    try {
      const stem = join(directory, 'relations')
      const args = [script, '--all', '--format', 'both', '--output', stem, '--graphdb-url', scope.repoUrl, '--repo', scope.repoId]
      await python('python', args, { cwd: directory, signal: context.signal, windowsHide: true, env: pythonEnv })
      const files = ['relations.json', 'relations.ttl']
      return await this.projects.run(context.run.projectId, context.signal, async (signal) => {
        const output: string[] = []
        for (const file of files) {
          const path = 'output/' + file
          if (this.projects.partitionOf(context.run.projectId, path) === 'readonly-baseline') {
            throw projectError('ORIGINAL_BASELINE_IMMUTABLE', 'Cannot write a report over a read-only baseline')
          }
          const data = await readFile(join(directory, file), { signal })
          signal.throwIfAborted()
          await writeFileAtomic(managedPath(root, path), data, privateWrite)
          output.push(path)
        }
        return output
      })
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  }

  private async materializeSource(path: string, context: WorkflowStageContext): Promise<string> {
    if (!path.startsWith('.modeling/staging/template-inputs/')) return path
    const root = context.project.workspaceRoot
    const name = basename(path)
    const output = managedPath(root, name)
    const contents = await readFile(managedPath(root, path), { signal: context.signal })
    return this.projects.run(context.run.projectId, context.signal, async (signal) => {
      if ((await fileStatus(output)) !== undefined) {
        const prior = await readFile(output, { signal })
        if (!prior.equals(contents)) throw projectError('CONFLICT', 'A different original file already exists', { path: name })
        return name
      }
      if (this.projects.partitionOf(context.run.projectId, name) === 'readonly-baseline') {
        throw projectError('ORIGINAL_BASELINE_IMMUTABLE', 'Cannot replace a protected original')
      }
      signal.throwIfAborted()
      await writeFileAtomic(output, contents, privateWrite)
      return name
    })
  }

  private async readItemizerChunks(root: string, signal: AbortSignal): Promise<z.infer<typeof itemizerChunksSchema>> {
    const text = await readFile(managedPath(root, 'chunks.json'), { encoding: 'utf8', signal })
    const parsed = itemizerChunksSchema.safeParse(JSON.parse(text.replace(/^\uFEFF/, '')))
    if (!parsed.success) throw projectError('INVALID_WORKFLOW', 'Valid chunks.json is required before locking original entries')
    return parsed.data
  }

  private async runItemizerScript(name: string, root: string, signal: AbortSignal): Promise<void> {
    const script = await this.script('requirement-itemizer', name, signal)
    try {
      await python('python', [script, root], { cwd: root, signal, windowsHide: true, env: pythonEnv })
    } catch (error) {
      if (signal.aborted) throw error
      throw projectError('WORKFLOW_BLOCKED', 'Itemizer script ' + name + ' failed: ' + pythonDetail(error), { script: name })
    }
  }

  private async materializeItemization(
    projectId: ProjectId, root: string, signal: AbortSignal,
  ): Promise<z.infer<typeof itemizerChunksSchema>> {
    return this.projects.run(projectId, signal, async (control) => {
      const rootEntries = await readDirectory(root)
      const hasFlatChunks = rootEntries.some(entry => entry.isFile() && /^chunk_.*\.md$/i.test(entry.name))
      if (hasFlatChunks) await this.runItemizerScript('organize_tree.py', root, control)
      let raw = await this.readItemizerChunks(root, control)
      const missingCanonical = raw.chunks.some(chunk =>
        chunk.chunk_type === 'functional_requirement' && chunk.canonical_function_name == null)
      if (missingCanonical) {
        await this.runItemizerScript('enrich_chunks.py', root, control)
        raw = await this.readItemizerChunks(root, control)
      }
      if (raw.project_relation_seed != null) {
        if (this.projects.partitionOf(projectId, 'requirement_relations.json') === 'readonly-baseline') {
          throw projectError('ORIGINAL_BASELINE_IMMUTABLE', 'Cannot generate relations over a read-only baseline')
        }
        await this.runItemizerScript('generate_relations.py', root, control)
        if (needsParentRelationFix(raw)) await this.runItemizerScript('fix_parent_relations.py', root, control)
      }
      return raw
    })
  }

  private async optionalScript(skill: string, name: string, signal: AbortSignal): Promise<string | undefined> {
    const definition = await this.ctx.skills.get(skill, { signal })
    if (definition?.resourceBase?.kind !== 'directory') return undefined
    const path = managedPath(definition.resourceBase.path, 'scripts/' + name)
    return (await fileStatus(path))?.isFile() ? path : undefined
  }

  private async script(skill: string, name: string, signal: AbortSignal): Promise<string> {
    const definition = await this.ctx.skills.get(skill, { signal })
    if (definition?.resourceBase?.kind !== 'directory') throw projectError('NOT_FOUND', 'The native Skill script directory is unavailable', { skill })
    const path = managedPath(definition.resourceBase.path, 'scripts/' + name)
    if (!(await fileStatus(path))?.isFile()) throw projectError('NOT_FOUND', 'Native Skill script is missing', { skill, name })
    return path
  }

  private inputs(context: WorkflowStageContext): Values {
    const values = context.values
    const source = values.source ?? values.mineruMd
    const directory = featureDirectory(values)
    return { ...values, ...(source === undefined ? {} : { source }),
      ...(directory === undefined ? {} : { featureDir: directory }) }
  }

  private async artifacts(context: WorkflowStageContext, contract: SkillIoContract | undefined): Promise<Map<string, string>> {
    const directory = featureDirectory(context.values)
    const root = context.project.workspaceRoot
    const files = new Map<string, string>()
    for await (const path of activeFiles(root, directory ?? '', context.signal)) {
      const relative = directory === undefined ? path : path.slice(directory.length + 1)
      if (!(contract?.outputs ?? []).some(output => artifactMatches(output, relative))) continue
      const status = await fileStatus(managedPath(root, path))
      if (status !== undefined) files.set(path, [status.mtimeMs, status.size, status.ino].join(':'))
    }
    return files
  }

  private async parent(context: WorkflowStageContext): Promise<Agent> {
    const session = SessionId(context.run.sessionId)
    const online = this.ctx.agents.get(session)
    if (online !== undefined) return online
    let resume = this.retained.get(session)
    if (resume === undefined) {
      resume = this.ctx.agents.resume({ resumeSessionId: session, signal: context.signal })
      this.retained.set(session, resume)
    }
    try {
      return (await resume).agent
    } catch (error) {
      if (this.retained.get(session) === resume) this.retained.delete(session)
      const concurrent = this.ctx.agents.get(session)
      if (concurrent !== undefined) return concurrent
      throw error
    }
  }

  private restrict(tools: ReadOnlyTools, child: Agent, readOnly: boolean): void {
    child.ctx.effect(() => {
      const deny = tools.schemas(child).map(tool => tool.name).filter(name =>
        readOnly ? !readOnlyTools.test(name) : noDelegation.has(name))
      return deny.length === 0 ? () => {} : tools.restrict({ deny })
    }, 'modeling-workflows: scoped tool mask')
  }
}
