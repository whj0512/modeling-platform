/** Adapts the workflow engine to native Harness child Sessions and project operations. */
import { execFile, spawn } from 'node:child_process'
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

import { resolveReachableLoopbackUrl } from '../projects/loopback-url.ts'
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
const pythonEnv: NodeJS.ProcessEnv = { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1' }
const INFERENCE_TIMEOUT_MS = 10 * 60_000
const QUERY_TIMEOUT_MS = 2 * 60_000
const MAX_OUTPUT_CHARS = 64 * 1024
const readOnlyTools = /^(?:read|view|grep|glob|search|list)(?:_|$)/
const noDelegation = new Set(['subagent', 'subagent_fork', 'subagent_control', 'modeling_run_workflow', 'ask_user_question'])
const shellOutcome = z.object({ kind: z.literal('foreground'), exitCode: z.int(), timedOut: z.literal(false), aborted: z.literal(false) })
const pythonFailureSchema = z.object({ stdout: z.string().optional(), stderr: z.string().optional() })
const relationsExportSchema = z.object({
  requirements: z.array(z.object({
    req_id: z.string(),
    req_name: z.string().optional(),
  })).default([]),
  requirement_relations: z.array(z.object({
    from_req_id: z.string(),
    to_req_id: z.string(),
    rel_type: z.string(),
    subtype: z.string().optional(),
    is_inferred: z.boolean().optional(),
    evidence: z.string().optional(),
  })).default([]),
})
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

function appendRollingTail(current: string, chunk: string): string {
  const combined = current + chunk
  return combined.length <= MAX_OUTPUT_CHARS ? combined : combined.slice(-MAX_OUTPUT_CHARS)
}

async function runPythonStreamed(
  args: readonly string[],
  options: {
    readonly cwd: string
    readonly signal: AbortSignal
    readonly timeoutMs: number
    readonly onLine?: (line: string) => void
  },
): Promise<{ readonly stdout: string; readonly stderr: string }> {
  options.signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    let settled = false
    let timedOut = false
    let stdout = ''
    let stderr = ''
    let pendingLine = ''
    const child = spawn('python', args, {
      cwd: options.cwd, windowsHide: true, env: pythonEnv, stdio: ['ignore', 'pipe', 'pipe'],
    })
    const cleanup = () => {
      clearTimeout(timer)
      options.signal.removeEventListener('abort', onAbort)
    }
    const terminate = () => {
      if (!child.killed) child.kill()
    }
    const onAbort = () => {
      terminate()
      if (settled) return
      settled = true
      cleanup()
      reject(options.signal.reason instanceof Error ? options.signal.reason : new Error('Aborted'))
    }
    const timer = setTimeout(() => {
      timedOut = true
      terminate()
    }, options.timeoutMs)
    options.signal.addEventListener('abort', onAbort, { once: true })

    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      stdout = appendRollingTail(stdout, chunk)
      if (options.onLine === undefined) return
      const parts = (pendingLine + chunk).split(/\r?\n/)
      pendingLine = parts.pop() ?? ''
      for (const line of parts) {
        const trimmed = line.trim()
        if (trimmed !== '') options.onLine(trimmed)
      }
    })
    child.stderr.on('data', (chunk: string) => {
      stderr = appendRollingTail(stderr, chunk)
    })
    child.once('error', (error) => {
      if (settled) return
      settled = true
      cleanup()
      reject(error)
    })
    child.once('close', (code) => {
      if (pendingLine.trim() !== '') options.onLine?.(pendingLine.trim())
      if (settled) return
      settled = true
      cleanup()
      if (options.signal.aborted) {
        reject(options.signal.reason instanceof Error ? options.signal.reason : new Error('Aborted'))
        return
      }
      if (timedOut) {
        const detail = [stderr, stdout].filter(Boolean).join('\n').trim().slice(-1500)
        reject(projectError('WORKFLOW_BLOCKED', 'GraphDB Python script timed out' + (detail === '' ? '' : ': ' + detail)))
        return
      }
      if (code !== 0) {
        const detail = [stderr, stdout].filter(Boolean).join('\n').trim().slice(-1500)
        reject(projectError('WORKFLOW_BLOCKED', 'GraphDB Python script failed (exit ' + String(code) + ')'
          + (detail === '' ? '' : ': ' + detail)))
        return
      }
      resolve({ stdout, stderr })
    })
  })
}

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
  if (url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '' || !/^[\p{L}\p{N}_-]+$/u.test(value.repoId)) {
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

const NON_ABOX_TTL_DIR = /(?:^|\/)(?:_staging|_old_backup|alignment_output|ontology|instances)\//i
const NON_ABOX_REPORT_TTL = /(?:^|[._-])(?:shacl(?:[._-]|\.ttl$)|report\.ttl$)/i
const NON_ABOX_RESERVED_TTL = /^(?:relations|requirement-ontology|requirement-shapes)\.ttl$/i

/**
 * Checks whether a workspace-relative path is a project ABox TTL candidate rather than a report or schema file.
 * @param relative - portable workspace-relative path.
 * @returns true when the path can be uploaded as a project ABox TTL.
 */
export function isAboxTtlPath(relative: string): boolean {
  if (!relative.toLowerCase().endsWith('.ttl')) return false
  if (NON_ABOX_TTL_DIR.test(relative)) return false
  const file = basename(relative)
  return !NON_ABOX_REPORT_TTL.test(file) && !NON_ABOX_RESERVED_TTL.test(file)
}

function narrowSingleAboxTtl(candidates: readonly string[], preferred?: string): string | undefined {
  if (preferred !== undefined && candidates.includes(preferred)) return preferred
  if (candidates.length === 1) return candidates[0]
  if (candidates.length <= 1) return undefined
  const directOutput = candidates.filter(path => /^output\/[^/]+\.ttl$/i.test(path))
  return directOutput.length === 1 ? directOutput[0] : undefined
}

/**
 * Resolves a single unambiguous ABox TTL path from fresh outputs, falling back to existing ABox TTLs on idempotent reruns.
 * @param freshPaths - paths whose file signature changed during the stage.
 * @param existingPaths - all matching paths currently present after the stage.
 * @param preferred - optional explicitly requested relative TTL output path.
 * @returns the unique ABox TTL path when unambiguous, plus the inspected candidate list.
 */
export function resolveAboxTtlPath(
  freshPaths: readonly string[],
  existingPaths: readonly string[],
  preferred?: string,
): { readonly path?: string; readonly candidates: readonly string[] } {
  const fresh = [...new Set(freshPaths.filter(isAboxTtlPath))]
  if (fresh.length > 0) {
    const picked = narrowSingleAboxTtl(fresh, preferred)
    return picked === undefined ? { candidates: fresh } : { path: picked, candidates: fresh }
  }
  const existing = [...new Set(existingPaths.filter(isAboxTtlPath))]
  const picked = narrowSingleAboxTtl(existing, preferred)
  return picked === undefined ? { candidates: existing } : { path: picked, candidates: existing }
}

function artifactMatches(output: string, relative: string): boolean {
  if (output === 'chunk-markdown') return relative.endsWith('.md')
  if (output === 'abox-ttl') return isAboxTtlPath(relative)
  if (output === 'relations-ttl') return relative.endsWith('.ttl')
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

/**
 * Builds a deterministic summary for the read-only GraphDB relations-query export.
 * @param scope - queried GraphDB server and repository.
 * @param rawJson - UTF-8 JSON text produced by query_relations.py.
 * @param artifactPaths - workspace-relative paths written by the query.
 * @returns concise summary with counts by relation type and key cross-requirement highlights.
 */
export function summarizeRelationsReport(
  scope: Pick<Scope, 'repoUrl' | 'repoId'>,
  rawJson: string,
  artifactPaths: readonly string[],
): string {
  const header = `GraphDB 只读关系查询已完成（${scope.repoUrl} / ${scope.repoId}）。`
  const filesLine = '产物：' + artifactPaths.join(', ')
  let parsed: z.infer<typeof relationsExportSchema>
  try {
    const validated = relationsExportSchema.safeParse(JSON.parse(rawJson.replace(/^\uFEFF/, '')))
    if (!validated.success) return [header, filesLine].join('\n')
    parsed = validated.data
  } catch {
    return [header, filesLine].join('\n')
  }
  const relations = parsed.requirement_relations
  let declared = 0
  let inferred = 0
  const byType = new Map<string, { total: number; declared: number; inferred: number }>()
  for (const relation of relations) {
    const isInferred = relation.is_inferred === true
    if (isInferred) inferred++
    else declared++
    const bucket = byType.get(relation.rel_type) ?? { total: 0, declared: 0, inferred: 0 }
    bucket.total++
    if (isInferred) bucket.inferred++
    else bucket.declared++
    byType.set(relation.rel_type, bucket)
  }
  const lines = [
    header,
    filesLine,
    `节点数：${String(parsed.requirements.length)}；关系总数：${String(relations.length)}（显式 ${String(declared)}，推理 ${String(inferred)}）`,
  ]
  if (byType.size > 0) {
    lines.push('按类型统计：')
    for (const [type, stats] of byType) {
      lines.push(`- ${type}：${String(stats.total)}（显式 ${String(stats.declared)}，推理 ${String(stats.inferred)}）`)
    }
  }
  const highlights = relations.filter(item => item.is_inferred === true || (item.rel_type !== '数据生产' && item.rel_type !== '数据消费'))
  if (highlights.length > 0) {
    lines.push('关键跨需求/推理关系（最多展示 10 条）：')
    for (const item of highlights.slice(0, 10)) {
      const tag = item.subtype != null && item.subtype !== '' ? `${item.rel_type} / ${item.subtype}` : item.rel_type
      const origin = item.is_inferred === true ? '（推理）' : ''
      lines.push(`- [${tag}]${origin} ${item.from_req_id} -> ${item.to_req_id}`)
    }
  }
  return lines.join('\n')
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
    const metadata = this.lookup(node.skillName)
    if (metadata?.securityLevel === 'privileged-auth') throw projectError('AUTHORIZATION_REQUIRED', 'Privileged Skills require a Host operation adapter')
    const definition = await this.ctx.skills.get(node.skillName, { signal: context.signal })
    if (definition === undefined) throw projectError('NOT_FOUND', 'Native Skill could not be loaded', { skillName: node.skillName })
    const values = this.inputs(context)
    const directory = featureDirectory(values)
    const root = context.project.workspaceRoot
    if (node.skillName === 'relations-query') {
      const queried = await this.queryRelations(context)
      const bindings = artifactBindings(metadata?.ioContract, queried.artifactPaths, directory)
      return {
        summary: queried.summary,
        artifactPaths: queried.artifactPaths,
        ...(Object.keys(bindings).length === 0 ? {} : { bindings }),
        exitCode: 0,
      }
    }
    const childId = SessionId('modeling-' + randomBytes(16).toString('hex'))
    this.childOwners.set(childId, SessionId(context.run.sessionId))
    try {
      const parent = await this.parent(context)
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
      if (metadata?.securityLevel === 'read-only') {
        stageHints.push(
          'This stage runs with read-only inspection tools only (no shell, python, or file-write tools).',
          'Do not search the host filesystem for Python or attempt to execute scripts; inspect workspace files directly and return a concise report.',
        )
      }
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
      if (node.skillName === 'dsl-to-ttl') {
        stageHints.push(
          'Generate a single project ABox TTL under output/<project>.ttl using scripts/dsl2ttl.py.',
          'Do not save SHACL or validation reports with a .ttl extension; write diagnostics as .txt, .md, or .json instead.',
        )
      }
      const before = await this.artifacts(context, metadata?.ioContract)
      const prompt = [
        metadata?.securityLevel === 'read-only'
          ? 'Inspect the supplied project files using read-only tools and summarize the findings concisely.'
          : 'Run the assigned native modeling Skill and use its existing scripts. Work only within the supplied project.',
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
        const freshPaths = [...new Set([...after]
          .filter(([path, signature]) => before.get(path) !== signature).map(([path]) => path))]
        if (metadata?.ioContract.outputs.some(path => path.endsWith('.json')) === true
          && metadata.ioContract.outputs.every(path => !freshPaths.some(produced => produced.endsWith('/' + path) || produced === path))) {
          throw projectError('WORKFLOW_BLOCKED', 'The Skill did not produce a fresh declared JSON artifact', { skillName: node.skillName })
        }
        const paths = [...new Set([...(preparedDslMap === undefined ? [] : [preparedDslMap]), ...freshPaths])]
        let ttlPath: string | undefined
        if (node.skillName === 'dsl-to-ttl') {
          const preferred = typeof values.outputTtlPath === 'string' ? relativePathSchema.safeParse(values.outputTtlPath).data : undefined
          const resolved = resolveAboxTtlPath(freshPaths, [...after.keys()], preferred)
          if (resolved.path === undefined) {
            const detail = resolved.candidates.length === 0
              ? 'No ABox TTL file was produced under the workspace'
              : 'Multiple candidate ABox TTL files found: ' + resolved.candidates.join(', ')
            throw projectError('WORKFLOW_BLOCKED', detail, { skillName: node.skillName, candidates: resolved.candidates })
          }
          ttlPath = resolved.path
          if (!paths.includes(ttlPath)) paths.push(ttlPath)
        } else {
          const ttls = paths.filter(isAboxTtlPath)
          ttlPath = ttls.length === 1 ? ttls[0] : undefined
        }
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
          const destination = await resolveReachableLoopbackUrl(graphdbDestination(scope), context.signal)
          const script = await this.script('relation-inference', 'run_inference.py', context.signal)
          const args = [script, '--graphdb-url', destination.href, '--repo', repoId]
          const { stdout } = await runPythonStreamed(args, {
            cwd: context.project.workspaceRoot, signal: context.signal, timeoutMs: INFERENCE_TIMEOUT_MS,
            onLine: (line) => { this.ctx.logger.info('relation-inference', { runId: context.run.runId, line }) },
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
    const url = await resolveReachableLoopbackUrl(graphdbDestination(scope), context.signal)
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
    await this.projects.run(project.projectId, context.signal, () => this.projects.save({
      ...this.projects.get(project.projectId),
      graphdbConfig: { repoUrl: scope.repoUrl, repoId: scope.repoId },
    }))
    return { summary: 'ABox appended', artifactPaths: [relative], exitCode: 0 }
  }

  private async queryRelations(
    context: WorkflowStageContext,
  ): Promise<{ readonly artifactPaths: readonly string[]; readonly summary: string }> {
    const root = context.project.workspaceRoot
    const scope = this.graphdbScope(context)
    const destination = await resolveReachableLoopbackUrl(graphdbDestination(scope), context.signal)
    const script = await this.script('relations-query', 'query_relations.py', context.signal)
    const directory = await mkdtemp(join(tmpdir(), 'modeling-query-'))
    try {
      const stem = join(directory, 'relations')
      const args = [script, '--all', '--format', 'both', '--output', stem, '--graphdb-url', destination.href, '--repo', scope.repoId]
      await runPythonStreamed(args, { cwd: directory, signal: context.signal, timeoutMs: QUERY_TIMEOUT_MS })
      const files = ['relations.json', 'relations.ttl']
      let rawJson = ''
      const artifactPaths = await this.projects.run(context.run.projectId, context.signal, async (signal) => {
        const output: string[] = []
        for (const file of files) {
          const path = 'output/' + file
          if (this.projects.partitionOf(context.run.projectId, path) === 'readonly-baseline') {
            throw projectError('ORIGINAL_BASELINE_IMMUTABLE', 'Cannot write a report over a read-only baseline')
          }
          const data = await readFile(join(directory, file), { signal })
          if (file === 'relations.json') rawJson = data.toString('utf8')
          signal.throwIfAborted()
          await writeFileAtomic(managedPath(root, path), data, privateWrite)
          output.push(path)
        }
        return output
      })
      return { artifactPaths, summary: summarizeRelationsReport(scope, rawJson, artifactPaths) }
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
