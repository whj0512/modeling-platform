/** Exercises Phase 4 decisions, isolation, replay and scoped grants deterministically. */
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, posix } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { z } from 'zod'
import { Context } from '@deepseek-ai/cordis'
import {
  MODELING_ERROR_CODES, runIdSchema, skillNameSchema, workflowDefinitionSchema, workflowIdSchema, workflowRunCheckpointSchema,
} from '@modeling/dsh-modeling-protocol'
import type { PromptTemplateSpec, RunId, WorkflowDefinition, WorkflowId, WorkflowNode, WorkflowRecord,
  WorkflowRunCheckpoint } from '@modeling/dsh-modeling-protocol'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ModelingWorkspaceGuard } from '../src/projects/workspace-guard.ts'
import { builtinSkillContracts } from '../src/skills/builtin-contracts.ts'
import { runAuthorizedGraphdb } from '../src/tools/graphdb-guard-hook.ts'
import { builtinWorkflows } from '../src/workflows/builtin-workflows.ts'
import {
  HarnessWorkflowRuntime, isAboxTtlPath, resolveAboxTtlPath, summarizeRelationsReport,
} from '../src/workflows/harness-runtime.ts'
import { ModelingHitlAuthorization } from '../src/workflows/hitl-auth.ts'
import { ModelingWorkflowEngine } from '../src/workflows/workflow-engine.ts'
import type { WorkflowRuntime } from '../src/workflows/workflow-engine.ts'
import { ModelingWorkflowService } from '../src/workflows/workflow-service.ts'
import { projectFixture } from './project-fixture.ts'
import { importWebHome } from '../scripts/import-web-home.ts'

function table<K, T>(check: (value: T) => T = value => value) {
  const rows = new Map<K, T>()
  return {
    get: (key: K) => rows.get(key),
    entries: () => rows.entries(),
    put(key: K, value: T) { rows.set(key, check(value)); return Promise.resolve() },
    delete: (key: K) => Promise.resolve(rows.delete(key)),
  }
}

const empty = { inputs: [], outputs: [], params: {} }
const skill = {
  kind: 'skill', nodeId: 'work', label: 'Work', skillName: skillNameSchema.parse('fixture-skill'),
} as const
function graph(nodes: readonly WorkflowNode[], extras: Partial<WorkflowDefinition> = {}): WorkflowDefinition {
  return workflowDefinitionSchema.parse({
    recordSchemaVersion: 1, workflowId: 'fixture', version: '1.0.0', label: 'Fixture', status: 'published',
    nodes, edges: [], exposedContract: empty, subWorkflowRefs: [], ...extras,
  })
}

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose()
})

async function fixture(overrides: Partial<WorkflowRuntime> = {}, realContracts = false) {
  const workspace = await projectFixture()
  cleanup.push(() => workspace.cleanup())
  const rows = table<RunId, WorkflowRunCheckpoint>(value => workflowRunCheckpointSchema.parse(value))
  const authorization = new ModelingHitlAuthorization(workspace.projects)
  const output = { summary: 'done', artifactPaths: [] }
  const executeSkill = vi.fn(() => Promise.resolve(output))
  const runtime: WorkflowRuntime = {
    executeSkill,
    challenge: () => Promise.resolve(output),
    batchItems: () => Promise.resolve([]),
    merge: () => Promise.resolve(),
    lockItemization: () => Promise.resolve([]),
    snapshot: () => Promise.resolve(),
    graphdbScope: () => ({ repoUrl: 'http://localhost:7200', repoId: 'fixture' }),
    graphdb: () => Promise.resolve(output),
    hostSlots: () => 7,
    ...overrides,
  }
  const templates = table<string, PromptTemplateSpec>()
  const catalog = new ModelingWorkflowService(table<WorkflowId, WorkflowRecord>(), table<string, WorkflowDefinition>(), {
    publishWorkflowTemplate: spec => templates.put(spec.templateId, spec),
    async removeWorkflowTemplate(id) { await templates.delete(id) },
  }, name => realContracts ? builtinSkillContracts.get(name) : { ioContract: empty, securityLevel: 'workspace-write' })
  function engine() {
    const nativeAuth = new ModelingHitlAuthorization(workspace.projects)
    const instance = new ModelingWorkflowEngine(
      rows, catalog, workspace.projects, nativeAuth, runtime, { maxConcurrency: 3, maxRetries: 2 },
    )
    cleanup.push(() => instance.close())
    return instance
  }
  const first = engine()
  const start = (definition: WorkflowDefinition) => first.startRun(
    { workflowId: definition.workflowId, workspaceRoot: workspace.root }, 'session', 'tool-call', workspace.signal,
  )
  return { workspace, runtime, authorization, rows, catalog, engine, first, start, executeSkill, templates }
}

function observe<T>(engine: ModelingWorkflowEngine, read: () => T | undefined): Promise<T> {
  return new Promise((resolve) => {
    const changed = () => {
      const current = read()
      if (current === undefined) return
      dispose()
      resolve(current)
    }
    const dispose = engine.subscribe(changed)
    changed()
  })
}

describe('Phase 4 workflow execution', () => {
  it('runs a separate Merge with the inputs captured by its completed ForEach', async () => {
    const items = [{ key: 'a', values: { featureDir: 'feature-a' } }, { key: 'b', values: { featureDir: 'feature-b' } }]
    const batchItems = vi.fn(() => Promise.resolve(items))
    const merge = vi.fn(() => Promise.resolve())
    const f = await fixture({ batchItems, merge })
    const definition = graph([
      { kind: 'foreach', nodeId: 'batch', label: 'Batch work', itemsBinding: 'items', bodyNodeId: skill.nodeId },
      skill,
      { kind: 'merge', nodeId: 'merge', label: 'Merge batch results', batchNodeId: 'batch' },
    ], { edges: [{ fromNodeId: 'batch', toNodeId: 'merge' }] })
    await f.catalog.seed([{ definition }])
    const result = await f.start(definition)
    expect(result.stages['fixture/merge']?.status).toBe('succeeded')
    expect(batchItems).toHaveBeenCalledTimes(1)
    expect(merge).toHaveBeenCalledExactlyOnceWith(items.map(item => item.values), expect.objectContaining({ stagePath: 'fixture/merge' }))
  })

  it('refreshes the authored shortcuts of existing built-in releases without replacing their graphs', async () => {
    const f = await fixture()
    await f.catalog.seed(builtinWorkflows.map(({ definition }) => ({ definition })))
    for (const id of ['wf-1', 'wf-e2e']) expect(f.templates.get(id)?.userSlots.map(slot => slot.key)).toEqual(['source'])
    expect(f.templates.get('wf-3')?.userSlots).toEqual([])

    await f.catalog.seed(builtinWorkflows)
    for (const { definition } of builtinWorkflows.filter(bundle => ['wf-1', 'wf-e2e'].includes(bundle.definition.workflowId))) {
      expect(f.catalog.getVersion(definition.workflowId, definition.version)).toEqual(definition)
      expect(f.templates.get(definition.workflowId)?.userSlots).toMatchObject([
        { key: 'sourceDoc', fileFormats: ['docx', 'pdf'], required: true },
        { key: 'mineruMd', fileFormats: ['md'], required: true },
      ])
    }
    expect(f.templates.get('wf-3')?.userSlots).toMatchObject([
      { key: 'repoUrl', type: 'text', required: true },
      { key: 'repoId', type: 'text', required: true },
    ])
  })

  it.each([
    { missing: 0, partial: 1 }, { missing: 1, partial: 0 }, { missing: 1, partial: 1 },
  ])('REG-02 blocks test generation for missing=$missing partial=$partial', async (summary) => {
    const f = await fixture()
    await writeFile(join(f.workspace.root, 'alignment_result.json'), JSON.stringify({ summary }))
    const def = graph([{
      kind: 'gate', nodeId: 'check', label: 'Check',
      rule: {
        kind: 'json-expr', artifactRelPath: 'alignment_result.json', expr: 'summary.missing == 0 && summary.partial == 0',
      },
    }, { ...skill, skillName: skillNameSchema.parse('requirement-to-testcase') }], {
      edges: [{ fromNodeId: 'check', toNodeId: 'work', condition: 'pass' }],
    })
    await f.catalog.seed([{ definition: def }])
    const run = await f.start(def)
    expect(run.status).toBe('blocked')
    expect(run.gateResults[0]?.details.metrics).toEqual(summary)
    expect(f.executeSkill).not.toHaveBeenCalled()
  })

  it.each([
    { coverage: ['aligned', 'partial'], blocked: true },
    { coverage: ['missing', 'aligned'], blocked: true },
    { coverage: [], blocked: true },
    { coverage: ['aligned'], blocked: false },
  ])('REG-02 evaluates the shipped WF-2 alignment rule for $coverage', async ({ coverage, blocked }) => {
    const f = await fixture()
    const wf = builtinWorkflows.find(item => item.definition.workflowId === 'wf-2')?.definition
    const gate = wf?.nodes.find(node => node.nodeId === 'check-alignment')
    const next = wf?.nodes.find(node => node.kind === 'skill' && node.skillName === 'requirement-to-testcase')
    if (gate?.kind !== 'gate' || next?.kind !== 'skill') throw new Error('WF-2 alignment or test generation missing')
    await writeFile(join(f.workspace.root, 'alignment_result.json'), JSON.stringify({
      blocking_requirement_ids: [], coverage: coverage.map(status => ({ status })),
    }))
    const definition = graph([gate, next], {
      edges: [{ fromNodeId: gate.nodeId, toNodeId: next.nodeId, condition: 'pass' }],
    })
    await f.catalog.seed([{ definition }])
    const run = await f.start(definition)
    expect(run.status).toBe(blocked ? 'blocked' : 'succeeded')
    expect(f.executeSkill).toHaveBeenCalledTimes(blocked ? 0 : 1)
  })

  it('REG-03 consumes only a matching one-use grant and sends zero unauthenticated requests for upload or inference', async () => {
    const f = await fixture({}, true)
    const runId = runIdSchema.parse('run-fixture')
    const destination = { repoUrl: 'http://localhost:7200', repoId: 'fixture' }
    const request = vi.fn(() => Promise.resolve('done'))
    const operations = ['append-abox', 'run-inference'] as const
    for (const operationScope of operations) {
      const use = { ...destination, runId, operationScope }
      await expect(runAuthorizedGraphdb(f.authorization, undefined, use, request))
        .rejects.toMatchObject({ code: MODELING_ERROR_CODES.AUTHORIZATION_REQUIRED })
    }
    expect(request).not.toHaveBeenCalled()
    const tokens = f.authorization.issueScopeToken(runId, { ...destination, allowedOps: operations, forbiddenOps: ['clear-repo'] })
    const token = tokens.get('append-abox')
    const use = { ...destination, runId, operationScope: 'append-abox' } as const
    for (const mismatch of [
      { ...use, runId: runIdSchema.parse('other-run') },
      { ...use, repoUrl: 'http://localhost:7201' },
      { ...use, operationScope: 'run-inference' as const },
    ]) {
      await expect(runAuthorizedGraphdb(f.authorization, token, mismatch, request))
        .rejects.toMatchObject({ code: MODELING_ERROR_CODES.AUTHORIZATION_REQUIRED })
    }
    await expect(runAuthorizedGraphdb(f.authorization, token, { ...use, repoId: 'another' }, request)).rejects.toThrow()
    expect(request).not.toHaveBeenCalled()
    await expect(runAuthorizedGraphdb(f.authorization, token, use, request)).resolves.toBe('done')
    await expect(runAuthorizedGraphdb(f.authorization, token, use, request)).rejects.toThrow()
    expect(request).toHaveBeenCalledTimes(1)
    const ontology = builtinWorkflows.find(bundle => bundle.definition.workflowId === 'wf-3')?.definition
    expect(ontology).toBeDefined()
    if (ontology === undefined) return
    const unsafe = { ...ontology, nodes: ontology.nodes.filter(node => node.nodeId !== 'authorize-upload'),
      edges: ontology.edges.filter(edge => edge.toNodeId !== 'authorize-upload' && edge.fromNodeId !== 'authorize-upload') }
    expect(f.catalog.dryRun(unsafe)).toContainEqual(expect.objectContaining({ code: MODELING_ERROR_CODES.MISSING_AUTH_GATE }))
  })

  it('REG-04 restores the durable Root approval on restart and resumes only after auditing it', async () => {
    const f = await fixture()
    const def = graph([{
      kind: 'hitl', nodeId: 'review', label: 'Review', request: { kind: 'confirm', summary: 'Review itemization' },
    }, skill], { edges: [{ fromNodeId: 'review', toNodeId: 'work', condition: 'approve' }] })
    await f.catalog.seed([{ definition: def }])
    const parked = observe(f.first, () => f.first.pending('session')[0])
    const original = f.start(def)
    const pending = await parked
    await f.first.close()
    expect((await original).status).toBe('awaiting-hitl')
    expect(f.executeSkill).not.toHaveBeenCalled()
    const restarted = f.engine()
    await restarted.restore()
    expect(restarted.pending('other-session')).toEqual([])
    expect(restarted.pending('session')).toEqual([pending])
    const result = observe(restarted, () => {
      const current = restarted.get(pending.runId)
      return current.status === 'succeeded' ? current : undefined
    })
    await restarted.resolveHitl({ runId: pending.runId, gateId: pending.request.gateId, decision: 'approved' })
    expect((await result).pendingHitl).toBeUndefined()
    expect(f.executeSkill).toHaveBeenCalledTimes(1)
    expect([...f.workspace.auditRows.values()]).toMatchObject([{ decision: 'approved', sessionId: 'session', runId: pending.runId }])
  })

  it('REG-04 restores imported WF-3 checkpoints without replaying upload or inference', async () => {
    const f = await fixture({}, true)
    await f.catalog.seed(builtinWorkflows)
    const waiting = observe(f.first, () => f.first.pending('session')[0])
    const original = f.first.startRun({
      workflowId: workflowIdSchema.parse('wf-3'), workspaceRoot: f.workspace.root,
    }, 'session', 'imported-tool', f.workspace.signal)
    const upload = await waiting
    await f.first.close()
    const parked = await original
    const { pendingHitl: _pending, ...rest } = parked
    const runs = {
      [parked.runId]: parked,
      interrupted: { ...rest, runId: 'interrupted', parentToolCallId: 'other', status: 'running' },
      queued: { ...rest, runId: 'queued', parentToolCallId: 'third', status: 'pending' },
    }
    const root = await mkdtemp(join(tmpdir(), 'modeling-import-run-'))
    cleanup.push(() => rm(root, { recursive: true, force: true }))
    const source = join(root, 'source')
    const target = join(root, 'web')
    const path = 'storages/modeling_workflow_runs.json'
    await mkdir(join(source, 'storages'), { recursive: true })
    await writeFile(join(source, path), JSON.stringify({
      unit: { name: 'modeling_workflow_runs', version: 1 }, global: null, tables: { runs },
    }))
    await writeFile(join(source, 'storages/workspace.json'), JSON.stringify({
      unit: { name: 'workspace', version: 3 },
      global: { initialized: true, workspaceIds: ['w'], archivedSessionIds: [], pinnedSessionIds: [] },
      tables: {
        workspaces: { w: { title: 'W', sessionIds: ['session'], createdAt: 'start', updatedAt: 'end', defaultEnvironmentId: 'e' } },
        environments: { e: { resources: [{ kind: 'dir', path: f.workspace.root }] } },
      },
    }))
    const dir = join(source, 'sessions', '--' + f.workspace.root.replace(/[:\\/]+/g, '-').replace(/^-+/, '') + '--', 'session')
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'session.v4.jsonl.zstd'), zstdCompressSync(JSON.stringify({
      type: 'session', version: 4, id: 'session', cwd: f.workspace.root, createdAt: 1, delegationDepth: 0, isSeeded: false,
    }) + '\n'))
    await importWebHome(source, target)
    const stored = z.object({ tables: z.object({ runs: z.record(z.string(), workflowRunCheckpointSchema) }) })
      .parse(JSON.parse(await readFile(join(target, path), 'utf8')))
    const rows = table<RunId, WorkflowRunCheckpoint>(record => workflowRunCheckpointSchema.parse(record))
    for (const record of Object.values(stored.tables.runs)) await rows.put(record.runId, record)
    const sent: string[] = []
    function restart() {
      const auth = new ModelingHitlAuthorization(f.workspace.projects)
      const engine = new ModelingWorkflowEngine(rows, f.catalog, f.workspace.projects, auth, {
        ...f.runtime,
        async graphdb(operation, scope, token, context) {
          const use = { operationScope: operation, repoId: scope.repoId, repoUrl: scope.repoUrl, runId: context.run.runId }
          const dispatch = () => {
            expect([...f.workspace.auditRows.values()].some(record =>
              record.actor === 'root-session-user' && record.decision === 'approved' && record.scopeSummary === operation)).toBe(true)
            sent.push(operation)
            return Promise.resolve({ summary: 'done', artifactPaths: [] })
          }
          const result = await runAuthorizedGraphdb(auth, token, use, dispatch)
          await expect(runAuthorizedGraphdb(auth, token, use, dispatch)).rejects.toThrow()
          return result
        },
      }, { maxConcurrency: 3, maxRetries: 2 })
      cleanup.push(() => engine.close())
      return engine
    }
    const first = restart()
    await first.restore()
    expect(first.get(runIdSchema.parse('interrupted')).status).toBe('failed')
    expect(first.get(runIdSchema.parse('queued')).status).toBe('failed')
    expect(first.pending('session')).toEqual([upload])
    expect(first.pending('other')).toEqual([])
    expect(sent).toEqual([])
    const inference = observe(first, () => first.pending('session').find(item => item.request.stagePath.endsWith('/authorize-inference')))
    await first.resolveHitl({
      runId: upload.runId, gateId: upload.request.gateId, decision: 'approved', confirmedScope: upload.request.scopeDetail,
    })
    const next = await inference
    await first.close()
    const second = restart()
    await second.restore()
    expect(sent).toEqual(['append-abox'])
    expect(second.pending('session')).toEqual([next])
    const settled = observe(second, () => second.get(next.runId).status === 'succeeded' ? true : undefined)
    await second.resolveHitl({
      runId: next.runId, gateId: next.request.gateId, decision: 'approved', confirmedScope: next.request.scopeDetail,
    })
    await settled
    await second.close()
    await restart().restore()
    expect(sent).toEqual(['append-abox', 'run-inference'])
  }, 20000)

  it('REG-05 limits ten batch items to three, isolates failure and retries only the failed item', async () => {
    let active = 0
    let peak = 0
    let fail = true
    const started: number[] = []
    let release = () => {}
    const released = new Promise<void>((resolve) => { release = resolve })
    const f = await fixture({
      batchItems: () => Promise.resolve(Array.from({ length: 10 }, (_, item) => ({ key: String(item), values: { item } }))),
      async executeSkill(_node, context) {
        const item = Number(context.values.item)
        started.push(item)
        active++
        peak = Math.max(peak, active)
        if (active === 3) release()
        try {
          await released
          if (item === 4 && fail) throw new Error('One failed item')
          return { summary: 'done', artifactPaths: [] }
        } finally {
          active--
        }
      },
    })
    const def = graph([{ kind: 'foreach', nodeId: 'batch', label: 'Batch', bodyNodeId: 'work', itemsBinding: 'items' }, skill])
    await f.catalog.seed([{ definition: def }])
    const first = await f.start(def)
    expect(peak).toBe(3)
    expect(started).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9])
    expect(first.status).toBe('failed')
    expect(Object.values(first.stages['fixture/batch']?.batchItems ?? {}).filter(item => item.status === 'succeeded')).toHaveLength(9)
    fail = false
    const result = observe(f.first, () => {
      const current = f.first.get(first.runId)
      return current.status === 'succeeded' ? current : undefined
    })
    await f.first.retryBatchItem({ runId: first.runId, stagePath: 'fixture/batch', itemKey: '4' })
    expect((await result).stages['fixture/batch']?.batchItems?.['4']).toMatchObject({ status: 'succeeded', attempts: 2 })
    expect(started.slice(10)).toEqual([4])
  })

  it('rejects nested cycles and validates all released graphs against native artifact contracts', async () => {
    const f = await fixture({}, true)
    await f.catalog.seed(builtinWorkflows)
    for (const { definition } of builtinWorkflows) expect(f.catalog.dryRun(definition)).toEqual([])
    const a = graph([{ kind: 'subworkflow', nodeId: 'self', label: 'Self',
      reference: { workflowId: graph([skill]).workflowId, kind: 'pinned', version: '1.0.0' } }])
    expect(f.catalog.dryRun(a)).toContainEqual(expect.objectContaining({
      code: MODELING_ERROR_CODES.WORKFLOW_CYCLE_DETECTED, path: ['fixture', 'fixture'],
    }))
  })

  it('runs the four composed releases through nested stages, approval and audit with isolated adapters', async () => {
    const completed: string[] = []
    const merge = vi.fn(() => Promise.resolve())
    const lockItemization = vi.fn(() => Promise.resolve([]))
    const snapshot = vi.fn(() => Promise.resolve())
    const graphdb = vi.fn(() => Promise.resolve({ summary: 'Isolated GraphDB outcome', artifactPaths: [] }))
    const f = await fixture({
      batchItems: () => Promise.resolve(['one', 'two'].map(featureDir => ({ key: featureDir, values: { featureDir } }))),
      graphdb, lockItemization, merge, snapshot,
      async executeSkill(node, { project, values, stagePath }, onChild) {
        completed.push(stagePath)
        const root = project.workspaceRoot
        await onChild(`child-${completed.length}`)
        if (node.nodeId === 'segment') {
          await writeFile(join(root, 'chunks.json'), JSON.stringify({ chunks: [{ title: 'First' }, { title: 'Second' }] }))
        }
        if (node.nodeId === 'align') {
          if (typeof values.featureDir !== 'string') throw new Error('Expected an isolated feature directory')
          const directory = join(root, values.featureDir)
          await mkdir(directory, { recursive: true })
          await Promise.all([
            writeFile(join(directory, 'alignment_result.json'), JSON.stringify({
              coverage: [{ status: 'covered' }], blocking_requirement_ids: [],
            })),
            writeFile(join(directory, 'alignment_grammar_validation.json'), JSON.stringify({
              passed: true, strict: true, grammar_runtime_ready: true,
              grammar_copies_synchronized: true, checker_copy_synchronized: true, upstream_requirements_unchanged: true,
            })),
          ])
        }
        if (node.nodeId === 'testcases') {
          if (typeof values.featureDir !== 'string') throw new Error('Expected an isolated feature directory')
          const testcaseDir = join(root, values.featureDir, 'testcase')
          await mkdir(testcaseDir, { recursive: true })
          await writeFile(join(testcaseDir, 'selfcheck_report.json'), JSON.stringify({
            execution_mode: 'formal', total: 25, passed: 25, failed: [],
          }))
        }
        return { summary: node.label, artifactPaths: [], childSessionId: `child-${completed.length}` }
      },
    }, true)
    await f.catalog.seed(builtinWorkflows)
    const definition = builtinWorkflows.find(bundle => bundle.definition.workflowId === 'wf-e2e')?.definition
    if (definition === undefined) throw new Error('Missing WF-E2E release')
    const task = f.start(definition)
    for (const gate of ['confirm-chunks', 'authorize-upload', 'authorize-inference']) {
      const pending = await observe(f.first, () => f.first.pending('session').find(entry => entry.request.stagePath.endsWith('/' + gate)))
      expect(graphdb).toHaveBeenCalledTimes(gate === 'authorize-inference' ? 1 : 0)
      await f.first.resolveHitl({
        runId: pending.runId, gateId: pending.request.gateId, decision: 'approved', confirmedScope: pending.request.scopeDetail,
      })
    }
    const result = await task
    expect(result.status).toBe('succeeded')
    expect(completed.filter(path => path.endsWith('/wf-2/testcases'))).toHaveLength(2)
    expect(completed.some(path => path.endsWith('/wf-3/query'))).toBe(true)
    expect(graphdb).toHaveBeenCalledTimes(2)
    expect(lockItemization).toHaveBeenCalledOnce()
    expect(merge).toHaveBeenCalledOnce()
    expect(snapshot).toHaveBeenCalledTimes(7)
    expect(result.dialogueTurns.some(turn => turn.childSessionId !== undefined && turn.speechAct === 'deliver')).toBe(true)
    expect([...f.workspace.auditRows.values()].filter(record => record.decision === 'approved')).toHaveLength(3)
  })

  it('materializes flat WF-1 chunk files through native itemizer scripts before locking the baseline', async () => {
    const skillRoot = await mkdtemp(join(tmpdir(), 'modeling-itemizer-skill-'))
    cleanup.push(() => rm(skillRoot, { recursive: true, force: true }))
    const scriptsDir = join(skillRoot, 'scripts')
    await mkdir(scriptsDir, { recursive: true })
    await Promise.all([
      writeFile(join(scriptsDir, 'organize_tree.py'), [
        'import json, shutil, sys',
        'from pathlib import Path',
        'root = Path(sys.argv[1])',
        'chunks_path = root / "chunks.json"',
        'data = json.loads(chunks_path.read_text(encoding="utf-8-sig"))',
        'for chunk in data["chunks"]:',
        '  src = next(root.glob(f"{chunk[\'chunk_id\']}_*.md"))',
        '  if chunk["chunk_type"] == "functional_requirement":',
        '    leaf = "".join(p["section_id"] + p["name"] for p in chunk["requirement_path"][-1:])',
        '    dest = root.joinpath(*[p["section_id"] + p["name"] for p in chunk["requirement_path"]], leaf + ".md")',
        '    chunk["source_relative_path"] = dest.relative_to(root).as_posix()',
        '  else:',
        '    sec = chunk["source_sections"][0]',
        '    dest = root / f"{sec[\'section_id\']}{sec[\'title\']}.md"',
        '  dest.parent.mkdir(parents=True, exist_ok=True)',
        '  shutil.move(str(src), str(dest))',
        '  print(f"[OK] {chunk[\'chunk_id\']} -> {dest.relative_to(root)}")',
        'chunks_path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\\n", encoding="utf-8")',
      ].join('\n'), 'utf8'),
      writeFile(join(scriptsDir, 'generate_relations.py'), [
        'import json, sys',
        'from pathlib import Path',
        'root = Path(sys.argv[1])',
        'data = json.loads((root / "chunks.json").read_text(encoding="utf-8-sig"))',
        'reqs = [{"name": c["canonical_function_name"], "aliases": [c["title"]], "requirement_level": "system",',
        '  "source_relative_path": c.get("source_relative_path")} for c in data["chunks"] if c["chunk_type"] == "functional_requirement"]',
        'out = {"schema_version": "2.0", "requirements": reqs, "relations": [], "external_references": [], "consistency_issues": []}',
        '(root / "requirement_relations.json").write_text(json.dumps(out, ensure_ascii=False, indent=2) + "\\n", encoding="utf-8")',
      ].join('\n'), 'utf8'),
      writeFile(join(scriptsDir, 'fix_parent_relations.py'), [
        'import json, sys',
        'from pathlib import Path',
        'root = Path(sys.argv[1])',
        'chunks = json.loads((root / "chunks.json").read_text(encoding="utf-8-sig"))',
        'rels_path = root / "requirement_relations.json"',
        'rels = json.loads(rels_path.read_text(encoding="utf-8-sig"))',
        'edge = chunks["project_relation_seed"]["inclusion_edges"][0]',
        'rels["requirements"].insert(0, {"name": edge["from"], "aliases": [edge["from"]], "requirement_level": "system",',
        '  "source_relative_path": None})',
        'rels["relations"].append({"source": edge["from"], "target": edge["to"], "relation_type": "inclusion",',
        '  "subtype": None, "is_inferred": False, "evidence": edge.get("evidence", [])})',
        'rels_path.write_text(json.dumps(rels, ensure_ascii=False, indent=2) + "\\n", encoding="utf-8")',
      ].join('\n'), 'utf8'),
      writeFile(join(scriptsDir, 'validate_chunks.py'), [
        'import json, sys',
        'from pathlib import Path',
        'data = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8-sig"))',
        'missing = [c.get("chunk_id", "?") for c in data.get("chunks", []) if c.get("chunk_type") == "functional_requirement" and not c.get("requirement_path")]',
        'if missing:',
        '  print("- missing requirement_path: " + ",".join(missing))',
        '  sys.exit(1)',
      ].join('\n'), 'utf8'),
    ])

    const workspace = await projectFixture()
    cleanup.push(() => workspace.cleanup())
    const guard = new ModelingWorkspaceGuard(workspace.projects, { defaultDirectory: workspace.root, get: () => workspace.root })
    const auth = new ModelingHitlAuthorization(workspace.projects)
    const fakeCtx = new Context()
    Object.defineProperty(fakeCtx, 'skills', {
      value: {
        get: (name: string) => Promise.resolve(name === 'requirement-itemizer'
          ? { name, resourceBase: { kind: 'directory', path: skillRoot }, content: '' } : undefined),
      },
    })
    const hostRuntime = new HarnessWorkflowRuntime(
      fakeCtx, workspace.projects, workspace.versions, guard, auth,
      { repoUrl: 'http://localhost:7200', repoId: 'fixture' }, name => builtinSkillContracts.get(name), () => 8,
    )

    await writeFile(join(workspace.root, 'source.docx'), 'doc', 'utf8')
    await writeFile(join(workspace.root, 'MinerU_source.md'), '# 1 导言\n\n# 5.1 轮端扭矩限制\n', 'utf8')

    const rows = table<RunId, WorkflowRunCheckpoint>(value => workflowRunCheckpointSchema.parse(value))
    const templates = table<string, PromptTemplateSpec>()
    const catalog = new ModelingWorkflowService(table<WorkflowId, WorkflowRecord>(), table<string, WorkflowDefinition>(), {
      publishWorkflowTemplate: spec => templates.put(spec.templateId, spec),
      async removeWorkflowTemplate(id) { await templates.delete(id) },
    }, name => builtinSkillContracts.get(name))
    await catalog.seed(builtinWorkflows)

    const runtime: WorkflowRuntime = {
      async executeSkill(node) {
        if (node.nodeId === 'segment') {
          await writeFile(join(workspace.root, 'chunks.json'), JSON.stringify({
            chunks: [
              {
                chunk_id: 'chunk_001', chunk_type: 'preamble', title: '导言',
                source_sections: [{ section_id: '1', title: '导言' }],
              },
              {
                chunk_id: 'chunk_002', chunk_type: 'functional_requirement', title: '轮端扭矩限制',
                canonical_function_name: '轮端扭矩限制', parent_requirement: null,
                requirement_path: [{ section_id: '5.1', name: '轮端扭矩限制' }],
                source_sections: [{ section_id: '5.1', title: '轮端扭矩限制' }],
              },
            ],
            project_relation_seed: {
              inclusion_edges: [{ from: '扭矩控制功能', to: '轮端扭矩限制', evidence: [{ section_id: '2', text: '包含轮端扭矩限制' }] }],
            },
          }, null, 2), 'utf8')
          return { summary: 'segmented', artifactPaths: ['chunks.json'], childSessionId: 'child-seg' }
        }
        await writeFile(join(workspace.root, 'chunk_001_preamble_导言.md'), '# 1 导言\n', 'utf8')
        await writeFile(join(workspace.root, 'chunk_002_functional_requirement_轮端扭矩限制.md'), '# 5.1 轮端扭矩限制\n', 'utf8')
        return {
          summary: 'extracted flat chunks',
          artifactPaths: ['chunk_001_preamble_导言.md', 'chunk_002_functional_requirement_轮端扭矩限制.md'],
          childSessionId: 'child-ext',
        }
      },
      challenge: () => Promise.resolve({ summary: 'ok', artifactPaths: [] }),
      batchItems: () => Promise.resolve([]),
      merge: () => Promise.resolve(),
      lockItemization: context => hostRuntime.lockItemization(context),
      snapshot: (trigger, context) => hostRuntime.snapshot(trigger, context),
      graphdbScope: () => ({ repoUrl: 'http://localhost:7200', repoId: 'fixture' }),
      graphdb: () => Promise.resolve({ summary: 'ok', artifactPaths: [] }),
      hostSlots: () => 7,
    }

    const engine = new ModelingWorkflowEngine(
      rows, catalog, workspace.projects, auth, runtime, { maxConcurrency: 3, maxRetries: 2 },
    )
    cleanup.push(() => engine.close())
    const runTask = engine.startRun({
      workflowId: workflowIdSchema.parse('wf-1'),
      workspaceRoot: workspace.root,
      input: { sourceDoc: 'source.docx', mineruMd: 'MinerU_source.md' },
    }, 'session', 'tool-call', workspace.signal)

    const pending = await observe(engine, () => engine.pending('session')[0])
    await engine.resolveHitl({
      runId: pending.runId, gateId: pending.request.gateId, decision: 'approved', confirmedScope: pending.request.scopeDetail,
    })
    const finalRun = await runTask

    expect(finalRun.status).toBe('succeeded')
    await expect(access(join(workspace.root, 'chunk_002_functional_requirement_轮端扭矩限制.md'))).rejects.toThrow()
    await expect(access(join(workspace.root, '5.1轮端扭矩限制/5.1轮端扭矩限制.md'))).resolves.toBeUndefined()
    await expect(access(join(workspace.root, '1导言.md'))).resolves.toBeUndefined()

    const chunks = JSON.parse(await readFile(join(workspace.root, 'chunks.json'), 'utf8')) as {
      chunks: { chunk_id: string; source_relative_path?: string }[]
    }
    expect(chunks.chunks.find(c => c.chunk_id === 'chunk_002')?.source_relative_path).toBe('5.1轮端扭矩限制/5.1轮端扭矩限制.md')

    const relations = JSON.parse(await readFile(join(workspace.root, 'requirement_relations.json'), 'utf8')) as {
      relations: { source: string; target: string }[]
    }
    expect(relations.relations).toEqual([expect.objectContaining({ source: '扭矩控制功能', target: '轮端扭矩限制' })])

    const lockedProject = workspace.projects.get(workspace.projectId)
    expect(lockedProject.readonlyBaselinePaths).toEqual(expect.arrayContaining([
      'source.docx', 'MinerU_source.md', '1导言.md', '5.1轮端扭矩限制/5.1轮端扭矩限制.md',
    ]))
    expect(lockedProject.readonlyBaselinePaths).not.toContain('requirement_relations.json')

    expect(finalRun.deliverables).toEqual(expect.arrayContaining([
      'chunks.json', 'requirement_relations.json', '1导言.md', '5.1轮端扭矩限制/5.1轮端扭矩限制.md',
    ]))
    expect(finalRun.deliverables.some(path => path.startsWith('chunk_'))).toBe(false)

    const gatePass = await hostRuntime.validateChunksGate({ root: workspace.root, signal: workspace.signal })
    expect(gatePass.passed).toBe(true)
  })

  it('refreshes built-in wf-2@1.0.0 in place, prepares requirement_dsl_map.json, and enforces strict grammar/testcase gates', async () => {
    const f = await fixture({}, true)
    const wf2 = builtinWorkflows.find(bundle => bundle.definition.workflowId === 'wf-2')?.definition
    expect(wf2).toBeDefined()
    if (wf2 === undefined) return

    const legacyWf2 = workflowDefinitionSchema.parse({
      ...wf2,
      nodes: wf2.nodes.filter(node => node.nodeId !== 'check-testcases'),
      edges: wf2.edges.filter(edge => edge.toNodeId !== 'check-testcases' && !(edge.fromNodeId === 'environment' && edge.toNodeId === 'external')),
    })
    await f.catalog.seed([{ definition: legacyWf2 }])
    expect(f.catalog.getVersion(wf2.workflowId, '1.0.0').nodes.some(node => node.nodeId === 'check-testcases')).toBe(false)

    await f.catalog.seed(builtinWorkflows)
    const refreshed = f.catalog.getVersion(wf2.workflowId, '1.0.0')
    expect(refreshed.nodes.some(node => node.nodeId === 'check-testcases')).toBe(true)
    expect(refreshed.edges).toContainEqual({ fromNodeId: 'environment', toNodeId: 'external' })

    const pipelineSkillRoot = await mkdtemp(join(tmpdir(), 'modeling-pipeline-skill-'))
    cleanup.push(() => rm(pipelineSkillRoot, { recursive: true, force: true }))
    const scriptsDir = join(pipelineSkillRoot, 'scripts')
    await mkdir(scriptsDir, { recursive: true })
    await writeFile(join(scriptsDir, 'build_dsl_map.py'), [
      'import json, sys',
      'from pathlib import Path',
      'feature_dir = Path(sys.argv[1])',
      'req = json.loads((feature_dir / "requirements.json").read_text(encoding="utf-8"))',
      'out = {"schema_version": "1.0", "run_id": req["run_id"], "feature_id": req["feature_id"], "stage": "dsl",',
      '  "source_sha256": req["source"]["sha256"], "coverage": [{"requirement_id": r["requirement_id"], "status": "covered",',
      '  "artifacts": ["Environment.dsl#Env"], "assertions": r["expected_results"], "uncovered_assertions": [], "reason": ""} for r in req["requirements"]]}',
      '(feature_dir / "requirement_dsl_map.json").write_text(json.dumps(out, ensure_ascii=False, indent=2) + "\\n", encoding="utf-8")',
    ].join('\n'), 'utf8')

    const guard = new ModelingWorkspaceGuard(f.workspace.projects, { defaultDirectory: f.workspace.root, get: () => f.workspace.root })
    const fakeCtx = new Context()
    Object.defineProperty(fakeCtx, 'skills', {
      value: {
        get: (name: string) => Promise.resolve(name === 'requirement-analysis-pipeline'
          ? { name, resourceBase: { kind: 'directory', path: pipelineSkillRoot }, content: '' } : undefined),
      },
    })
    const hostRuntime = new HarnessWorkflowRuntime(
      fakeCtx, f.workspace.projects, f.workspace.versions, guard, f.authorization,
      { repoUrl: 'http://localhost:7200', repoId: 'fixture' }, name => builtinSkillContracts.get(name), () => 8,
    )

    const featureDir = join(f.workspace.root, '5.1轮端扭矩限制')
    await mkdir(featureDir, { recursive: true })
    await writeFile(join(featureDir, 'requirements.json'), JSON.stringify({
      schema_version: '1.0', run_id: 'RUN-WF2-01', feature_id: '5.1', source: { path: '5.1.md', sha256: 'abc' },
      requirements: [{ requirement_id: 'REQ-1', expected_results: ['输出限制扭矩'] }],
    }), 'utf8')

    const stageRun = workflowRunCheckpointSchema.parse({
      recordSchemaVersion: 1, runId: 'run-wf2-prep', workflowId: 'wf-2', workflowVersion: '1.0.0',
      projectId: f.workspace.projectId, sessionId: 'session', parentToolCallId: 'tool-call', status: 'running',
      rootArgs: { featureMdPath: '5.1轮端扭矩限制/5.1轮端扭矩限制.md' },
      stages: {}, gateResults: [], dialogueTurns: [], deliverables: [],
      updatedAt: new Date().toISOString(),
    })
    const prepared = await hostRuntime.prepareDslMap({
      run: stageRun, project: f.workspace.projects.get(f.workspace.projectId), stagePath: 'wf-2/align',
      values: { featureMdPath: '5.1轮端扭矩限制/5.1轮端扭矩限制.md' }, signal: f.workspace.signal,
    })
    expect(prepared).toBe('5.1轮端扭矩限制/requirement_dsl_map.json')
    const dslMap = JSON.parse(await readFile(join(featureDir, 'requirement_dsl_map.json'), 'utf8')) as { stage: string; coverage: unknown[] }
    expect(dslMap).toMatchObject({ stage: 'dsl', coverage: [{ requirement_id: 'REQ-1', status: 'covered' }] })

    const blockedCase = await fixture({
      async executeSkill(node, { project, values }, onChild) {
        await onChild('child-' + node.nodeId)
        const dir = join(project.workspaceRoot, typeof values.featureDir === 'string' ? values.featureDir : 'feat')
        await mkdir(join(dir, 'testcase'), { recursive: true })
        if (node.nodeId === 'align') {
          await writeFile(join(dir, 'alignment_result.json'), JSON.stringify({
            coverage: [{ status: 'covered' }], blocking_requirement_ids: [],
          }))
          await writeFile(join(dir, 'alignment_grammar_validation.json'), JSON.stringify({
            passed: true, strict: true, grammar_runtime_ready: true,
            grammar_copies_synchronized: true, checker_copy_synchronized: true, upstream_requirements_unchanged: true,
          }))
        }
        if (node.nodeId === 'testcases') {
          await writeFile(join(dir, 'testcase', 'selfcheck_report.json'), JSON.stringify({
            execution_mode: 'formal', total: 25, passed: 23, failed: ['C3', 'F3'],
          }))
        }
        return { summary: node.label, artifactPaths: [], childSessionId: 'child-' + node.nodeId }
      },
    }, true)
    await blockedCase.catalog.seed(builtinWorkflows)
    const blockedRun = await blockedCase.first.startRun({
      workflowId: workflowIdSchema.parse('wf-2'), workspaceRoot: blockedCase.workspace.root,
      input: { featureMdPath: 'feat/feat.md' },
    }, 'session', 'tool-call', blockedCase.workspace.signal)
    expect(blockedRun.status).toBe('blocked')
    const testcaseGate = blockedRun.gateResults.find(gate => gate.stagePath === 'wf-2/check-testcases')
    expect(testcaseGate?.passed).toBe(false)
    expect(testcaseGate?.details.blockers).toEqual(['C3', 'F3'])
  })

  it('allows disjoint wf-2 runs concurrently in one project while enforcing shared FIFO concurrency and scope conflicts', async () => {
    let active = 0
    let peak = 0
    let releaseBatch = () => {}
    const batchReady = new Promise<void>((resolve) => { releaseBatch = resolve })
    let entered = 0

    const f = await fixture({
      async executeSkill(node, { project, values }, onChild) {
        await onChild('child-' + node.nodeId)
        const relDir = typeof values.featureDir === 'string'
          ? values.featureDir
          : typeof values.featureMdPath === 'string' ? posix.dirname(values.featureMdPath) : 'feat'
        const dir = join(project.workspaceRoot, relDir)
        if (node.nodeId === 'context') {
          active++
          peak = Math.max(peak, active)
          entered++
          if (entered === 3) releaseBatch()
          try {
            await batchReady
          } finally {
            active--
          }
        }
        await mkdir(join(dir, 'testcase'), { recursive: true })
        if (node.nodeId === 'align') {
          await writeFile(join(dir, 'alignment_result.json'), JSON.stringify({
            coverage: [{ status: 'covered' }], blocking_requirement_ids: [],
          }))
          await writeFile(join(dir, 'alignment_grammar_validation.json'), JSON.stringify({
            passed: true, strict: true, grammar_runtime_ready: true,
            grammar_copies_synchronized: true, checker_copy_synchronized: true, upstream_requirements_unchanged: true,
          }))
        }
        if (node.nodeId === 'testcases') {
          await writeFile(join(dir, 'testcase', 'selfcheck_report.json'), JSON.stringify({
            execution_mode: 'formal', total: 25, passed: 25, failed: [],
          }))
        }
        return { summary: node.label, artifactPaths: [], childSessionId: 'child-' + node.nodeId }
      },
    }, true)
    await f.catalog.seed(builtinWorkflows)

    const features = ['5.1轮端扭矩限制', '5.2加速踏板控制', '5.3制动能量回收', '5.4蠕行控制']
    const runs = await Promise.all(features.map((dir, index) => f.first.startRun({
      workflowId: workflowIdSchema.parse('wf-2'), workspaceRoot: f.workspace.root,
      input: { featureMdPath: `${dir}/${dir}.md` },
    }, `session-${index}`, `call-${index}`, f.workspace.signal)))

    expect(peak).toBe(3)
    expect(runs.every(run => run.status === 'succeeded')).toBe(true)
    expect(new Set(runs.map(run => run.runId)).size).toBe(4)
  })

  it('rejects overlapping feature paths, project-exclusive runs, and rollback/baseline mutations while a feature run is active', async () => {
    let releaseFirst = () => {}
    const holdFirst = new Promise<void>((resolve) => { releaseFirst = resolve })
    let firstStarted = () => {}
    const startedFirst = new Promise<void>((resolve) => { firstStarted = resolve })
    let releaseSibling = () => {}
    const holdSibling = new Promise<void>((resolve) => { releaseSibling = resolve })

    const f = await fixture({
      async executeSkill(node, { project, values }, onChild) {
        await onChild('child-' + node.nodeId)
        const relDir = typeof values.featureDir === 'string'
          ? values.featureDir
          : typeof values.featureMdPath === 'string' ? posix.dirname(values.featureMdPath) : 'feat'
        const dir = join(project.workspaceRoot, relDir)
        if (node.nodeId === 'context' && relDir === '3.3充放电显示') {
          firstStarted()
          await holdFirst
        }
        if (node.nodeId === 'context' && relDir === '3.30其他功能') {
          await holdSibling
        }
        await mkdir(join(dir, 'testcase'), { recursive: true })
        if (node.nodeId === 'align') {
          await writeFile(join(dir, 'alignment_result.json'), JSON.stringify({
            coverage: [{ status: 'covered' }], blocking_requirement_ids: [],
          }))
          await writeFile(join(dir, 'alignment_grammar_validation.json'), JSON.stringify({
            passed: true, strict: true, grammar_runtime_ready: true,
            grammar_copies_synchronized: true, checker_copy_synchronized: true, upstream_requirements_unchanged: true,
          }))
        }
        if (node.nodeId === 'testcases') {
          await writeFile(join(dir, 'testcase', 'selfcheck_report.json'), JSON.stringify({
            execution_mode: 'formal', total: 25, passed: 25, failed: [],
          }))
        }
        return { summary: node.label, artifactPaths: [], childSessionId: 'child-' + node.nodeId }
      },
    }, true)
    await f.catalog.seed(builtinWorkflows)

    const primary = f.first.startRun({
      workflowId: workflowIdSchema.parse('wf-2'), workspaceRoot: f.workspace.root,
      input: { featureMdPath: '3.3充放电显示/3.3充放电显示.md' },
    }, 'session-a', 'call-a', f.workspace.signal)
    await startedFirst

    await expect(f.first.startRun({
      workflowId: workflowIdSchema.parse('wf-2'), workspaceRoot: f.workspace.root,
      input: { featureMdPath: '3.3充放电显示/3.3充放电显示.md' },
    }, 'session-b', 'call-same', f.workspace.signal)).rejects.toMatchObject({ code: MODELING_ERROR_CODES.CONFLICT })

    await expect(f.first.startRun({
      workflowId: workflowIdSchema.parse('wf-2'), workspaceRoot: f.workspace.root,
      input: { featureMdPath: '3.3充放电显示/3.3.7剩余充电时间/3.3.7.md' },
    }, 'session-b', 'call-nested', f.workspace.signal)).rejects.toMatchObject({ code: MODELING_ERROR_CODES.CONFLICT })

    await expect(f.first.startRun({
      workflowId: workflowIdSchema.parse('wf-3'), workspaceRoot: f.workspace.root,
    }, 'session-b', 'call-wf3', f.workspace.signal)).rejects.toMatchObject({ code: MODELING_ERROR_CODES.CONFLICT })

    expect(() => { f.first.assertProjectIdle(f.workspace.projectId) })
      .toThrow(/already running or awaiting approval/)

    const sibling = f.first.startRun({
      workflowId: workflowIdSchema.parse('wf-2'), workspaceRoot: f.workspace.root,
      input: { featureMdPath: '3.30其他功能/3.30其他功能.md' },
    }, 'session-b', 'call-sibling', f.workspace.signal)

    releaseFirst()
    releaseSibling()
    const [primaryDone, siblingDone] = await Promise.all([primary, sibling])
    expect(primaryDone.status).toBe('succeeded')
    expect(siblingDone.status).toBe('succeeded')
    expect(() => { f.first.assertProjectIdle(f.workspace.projectId) }).not.toThrow()
  })

  it('blocks feature runs while a project-exclusive workflow is awaiting HITL and binds ttlSnapshotId in wf-3', async () => {
    let observedSnapshot: unknown
    const f = await fixture({
      snapshot: trigger => Promise.resolve(trigger === 'ttl-generated' ? 'snap-2026-12-05t00-00-00-000z' : undefined),
      graphdb(_operation, _scope, _token, context) {
        if (context.values.ttlSnapshotId !== undefined) observedSnapshot = context.values.ttlSnapshotId
        return Promise.resolve({ summary: 'done', artifactPaths: [] })
      },
      async executeSkill(node, _context, onChild) {
        await onChild('child-' + node.nodeId)
        return Promise.resolve({
          summary: node.label, artifactPaths: [],
          ...(node.nodeId === 'ttl' ? { bindings: { ttlPath: 'output/abox.ttl' } } : {}),
        })
      },
    }, true)
    await f.catalog.seed(builtinWorkflows)

    const parked = observe(f.first, () => f.first.pending('session')[0])
    const wf3Task = f.first.startRun({
      workflowId: workflowIdSchema.parse('wf-3'), workspaceRoot: f.workspace.root,
    }, 'session', 'call-wf3', f.workspace.signal)
    const uploadGate = await parked

    await expect(f.first.startRun({
      workflowId: workflowIdSchema.parse('wf-2'), workspaceRoot: f.workspace.root,
      input: { featureMdPath: '5.1/5.1.md' },
    }, 'session-2', 'call-wf2-blocked', f.workspace.signal)).rejects.toMatchObject({ code: MODELING_ERROR_CODES.CONFLICT })

    await f.first.resolveHitl({
      runId: uploadGate.runId, gateId: uploadGate.request.gateId, decision: 'approved', confirmedScope: uploadGate.request.scopeDetail,
    })
    const inferGate = await observe(f.first, () => f.first.pending('session').find(item => item.request.stagePath.endsWith('/authorize-inference')))
    await f.first.resolveHitl({
      runId: inferGate.runId, gateId: inferGate.request.gateId, decision: 'approved', confirmedScope: inferGate.request.scopeDetail,
    })
    expect((await wf3Task).status).toBe('succeeded')
    expect(observedSnapshot).toBe('snap-2026-12-05t00-00-00-000z')
  })

  it('shares Root Session hostSlots FIFO across concurrent wf-2 runs without exceeding session capacity', async () => {
    let activeInSession = 0
    let peakInSession = 0
    const capacity = { refresh: () => {} }
    const f = await fixture({
      hostSlots: () => Math.max(0, 1 - activeInSession),
      async executeSkill(node, { project, values }, onChild) {
        activeInSession++
        peakInSession = Math.max(peakInSession, activeInSession)
        try {
          await onChild('child-' + node.nodeId)
          await Promise.resolve()
          const relDir = typeof values.featureMdPath === 'string' ? posix.dirname(values.featureMdPath) : 'feat'
          const dir = join(project.workspaceRoot, relDir)
          await mkdir(join(dir, 'testcase'), { recursive: true })
          if (node.nodeId === 'align') {
            await writeFile(join(dir, 'alignment_result.json'), JSON.stringify({
              coverage: [{ status: 'covered' }], blocking_requirement_ids: [],
            }))
            await writeFile(join(dir, 'alignment_grammar_validation.json'), JSON.stringify({
              passed: true, strict: true, grammar_runtime_ready: true,
              grammar_copies_synchronized: true, checker_copy_synchronized: true, upstream_requirements_unchanged: true,
            }))
          }
          if (node.nodeId === 'testcases') {
            await writeFile(join(dir, 'testcase', 'selfcheck_report.json'), JSON.stringify({
              execution_mode: 'formal', total: 25, passed: 25, failed: [],
            }))
          }
          return { summary: node.label, artifactPaths: [], childSessionId: 'child-' + node.nodeId }
        } finally {
          activeInSession--
          capacity.refresh()
        }
      },
    }, true)
    capacity.refresh = () => { f.first.refreshCapacity() }
    await f.catalog.seed(builtinWorkflows)

    const [runA, runB] = await Promise.all([
      f.first.startRun({
        workflowId: workflowIdSchema.parse('wf-2'), workspaceRoot: f.workspace.root,
        input: { featureMdPath: 'featA/featA.md' },
      }, 'shared-session', 'call-a', f.workspace.signal),
      f.first.startRun({
        workflowId: workflowIdSchema.parse('wf-2'), workspaceRoot: f.workspace.root,
        input: { featureMdPath: 'featB/featB.md' },
      }, 'shared-session', 'call-b', f.workspace.signal),
    ])

    expect(peakInSession).toBe(1)
    expect(runA.status).toBe('succeeded')
    expect(runB.status).toBe('succeeded')
  })

  it('propagates Root Session chosen GraphDB URL and repository through wf-3 while rejecting operation tampering', async () => {
    const observedScopes: { readonly op: string; readonly repoUrl: string; readonly repoId: string }[] = []
    let queryValues: Readonly<Record<string, unknown>> = {}
    const f = await fixture({
      graphdbScope(context) {
        return {
          repoUrl: typeof context.values.repoUrl === 'string' ? context.values.repoUrl : 'http://localhost:7200',
          repoId: typeof context.values.repoId === 'string' ? context.values.repoId : 'requirement',
        }
      },
      graphdb(operation, scope) {
        observedScopes.push({ op: operation, repoUrl: scope.repoUrl, repoId: scope.repoId })
        return Promise.resolve({ summary: 'ok', artifactPaths: [] })
      },
      async executeSkill(node, context, onChild) {
        await onChild('child-' + node.nodeId)
        if (node.nodeId === 'query') queryValues = context.values
        return Promise.resolve({
          summary: node.label, artifactPaths: [],
          ...(node.nodeId === 'ttl' ? { bindings: { ttlPath: 'output/abox.ttl' } } : {}),
        })
      },
    }, true)
    await f.catalog.seed(builtinWorkflows)

    const wf3Task = f.first.startRun({
      workflowId: workflowIdSchema.parse('wf-3'), workspaceRoot: f.workspace.root,
    }, 'session', 'call-wf3-custom', f.workspace.signal)

    const uploadGate = await observe(f.first, () => f.first.pending('session').find(
      item => item.request.stagePath === 'wf-3/authorize-upload',
    ))
    expect(uploadGate.request.scopeDetail).toMatchObject({
      kind: 'graphdb-auth', scope: { repoUrl: 'http://localhost:7200', repoId: 'requirement' },
    })
    if (uploadGate.request.scopeDetail.kind !== 'graphdb-auth') throw new Error('Expected graphdb-auth scope')

    // Reject operation privilege escalation
    await expect(f.first.resolveHitl({
      runId: uploadGate.runId, gateId: uploadGate.request.gateId, decision: 'approved',
      confirmedScope: {
        kind: 'graphdb-auth',
        scope: { ...uploadGate.request.scopeDetail.scope, allowedOps: ['append-abox', 'clear-repo'] },
      },
    })).rejects.toMatchObject({ code: MODELING_ERROR_CODES.AUTHORIZATION_REQUIRED })

    // Reject invalid repository ID
    await expect(f.first.resolveHitl({
      runId: uploadGate.runId, gateId: uploadGate.request.gateId, decision: 'approved',
      confirmedScope: {
        kind: 'graphdb-auth',
        scope: { ...uploadGate.request.scopeDetail.scope, repoId: 'bad/repo' },
      },
    })).rejects.toMatchObject({ code: MODELING_ERROR_CODES.INVALID_INPUT })

    // Approve with user-selected GraphDB server and new repository
    await f.first.resolveHitl({
      runId: uploadGate.runId, gateId: uploadGate.request.gateId, decision: 'approved',
      confirmedScope: {
        kind: 'graphdb-auth',
        scope: { ...uploadGate.request.scopeDetail.scope, repoUrl: 'http://192.168.10.20:7200/', repoId: 'vehicle_v2' },
      },
    })

    const inferGate = await observe(f.first, () => f.first.pending('session').find(
      item => item.request.stagePath === 'wf-3/authorize-inference',
    ))
    expect(inferGate.request.scopeDetail).toMatchObject({
      kind: 'graphdb-auth', scope: { repoUrl: 'http://192.168.10.20:7200', repoId: 'vehicle_v2' },
    })
    await f.first.resolveHitl({
      runId: inferGate.runId, gateId: inferGate.request.gateId, decision: 'approved',
      confirmedScope: inferGate.request.scopeDetail,
    })

    const finished = await wf3Task
    expect(finished.status).toBe('succeeded')
    expect(observedScopes).toEqual([
      { op: 'append-abox', repoUrl: 'http://192.168.10.20:7200', repoId: 'vehicle_v2' },
      { op: 'run-inference', repoUrl: 'http://192.168.10.20:7200', repoId: 'vehicle_v2' },
    ])
    expect(queryValues).toMatchObject({ repoUrl: 'http://192.168.10.20:7200', repoId: 'vehicle_v2' })
    const uploadAudit = [...f.workspace.auditRows.values()].find(row => row.targetResource === 'http://192.168.10.20:7200/vehicle_v2')
    expect(uploadAudit?.details).toMatchObject({
      requestedDestination: { repoUrl: 'http://localhost:7200', repoId: 'requirement' },
    })
  })

  it('filters auxiliary SHACL/report TTLs, supports idempotent dsl-to-ttl reruns, and fails fast on missing or ambiguous ABox TTLs', async () => {
    expect(isAboxTtlPath('output/418-整车系统限制.ttl')).toBe(true)
    expect(isAboxTtlPath('output/418-整车系统限制.shacl-report.ttl')).toBe(false)
    expect(isAboxTtlPath('output/relations.ttl')).toBe(false)
    expect(isAboxTtlPath('output/_staging/418-整车系统限制.ttl')).toBe(false)
    expect(isAboxTtlPath('requirement-ontology.ttl')).toBe(false)
    expect(isAboxTtlPath('requirement-shapes.ttl')).toBe(false)

    // Fresh ABox alongside SHACL report TTL
    expect(resolveAboxTtlPath(
      ['output/418-整车系统限制.shacl-report.ttl', 'output/418-整车系统限制.ttl'],
      ['output/418-整车系统限制.shacl-report.ttl', 'output/418-整车系统限制.ttl', 'output/relations.ttl'],
    )).toEqual({ path: 'output/418-整车系统限制.ttl', candidates: ['output/418-整车系统限制.ttl'] })

    // Idempotent rerun: freshPaths empty, single existing ABox TTL present
    expect(resolveAboxTtlPath(
      [],
      ['output/418-整车系统限制.ttl', 'output/418-整车系统限制.shacl-report.ttl', 'output/relations.ttl'],
    )).toEqual({ path: 'output/418-整车系统限制.ttl', candidates: ['output/418-整车系统限制.ttl'] })

    // Ambiguous two ABox TTLs under output/
    expect(resolveAboxTtlPath(
      ['output/a.ttl', 'output/b.ttl'],
      ['output/a.ttl', 'output/b.ttl'],
    )).toEqual({ candidates: ['output/a.ttl', 'output/b.ttl'] })

    // Exercise HarnessWorkflowRuntime.executeSkill for dsl-to-ttl end-to-end
    const workspace = await projectFixture()
    cleanup.push(() => workspace.cleanup())
    await mkdir(join(workspace.root, 'output'), { recursive: true })
    const outputTtl = join(workspace.root, 'output', '418-整车系统限制.ttl')
    const shaclReportTtl = join(workspace.root, 'output', '418-整车系统限制.shacl-report.ttl')
    await writeFile(outputTtl, '<urn:a> <urn:b> <urn:c> .\n', 'utf8')
    await writeFile(shaclReportTtl, '<urn:r> <urn:p> <urn:o> .\n', 'utf8')

    let onChildAction: () => Promise<void> = () => Promise.resolve()
    const ctx = new Context()
    ctx.reflect.provide('workingDirectory', { get: () => workspace.root })
    ctx.reflect.provide('skills', {
      get: () => Promise.resolve({ name: 'dsl-to-ttl', content: 'dsl-to-ttl fixture', resourceBase: undefined }),
    })
    ctx.reflect.provide('agents', {
      get: () => ({ id: 'session-ttl', session: { id: 'session-ttl', header: { cwd: workspace.root } }, ctx }),
    })
    ctx.reflect.provide('subagents', {
      on: () => () => {},
      startActivation: async ({ childId }: { readonly childId: string }) => {
        await onChildAction()
        return {
          childId,
          result: Promise.resolve({ stopReason: 'completed', lastAssistantMessage: [{ type: 'text', text: 'ok' }], output: [] }),
          dispose: () => Promise.resolve(),
        }
      },
    })
    ctx.reflect.provide('tools', { schemas: () => [], restrict: () => () => {} })
    const guard = new ModelingWorkspaceGuard(workspace.projects, { get: () => workspace.root } as never)
    const auth = new ModelingHitlAuthorization(workspace.projects)
    const runtime = new HarnessWorkflowRuntime(
      ctx, workspace.projects, workspace.versions, guard, auth,
      { repoUrl: 'http://localhost:7200', repoId: 'requirement' },
      name => builtinSkillContracts.get(name),
      () => 4,
    )
    cleanup.push(() => runtime.close())
    const ttlNode = { kind: 'skill', nodeId: 'ttl', label: 'dsl-to-ttl', skillName: skillNameSchema.parse('dsl-to-ttl') } as const
    const runCheckpoint = workflowRunCheckpointSchema.parse({
      recordSchemaVersion: 1, runId: 'run-ttl-test', sessionId: 'session-ttl', parentToolCallId: 'call-ttl',
      projectId: workspace.projectId, workflowId: 'wf-3', workflowVersion: '1.0.0', status: 'running',
      rootArgs: {}, stages: {}, dialogueTurns: [], gateResults: [], deliverables: [], updatedAt: '2026-12-13T00:00:00.000Z',
    })
    const stageContext = {
      run: runCheckpoint, project: workspace.projects.get(workspace.projectId),
      stagePath: 'wf-3/ttl', values: {}, signal: workspace.signal,
    }

    // 1) Byte-identical rerun: neither TTL changes on disk -> still resolves unique ABox TTL
    const idempotent = await runtime.executeSkill(ttlNode, stageContext, () => Promise.resolve())
    expect(idempotent.bindings).toMatchObject({ ttlPath: 'output/418-整车系统限制.ttl', 'abox-ttl': 'output/418-整车系统限制.ttl' })
    expect(idempotent.artifactPaths).toContain('output/418-整车系统限制.ttl')
    expect(idempotent.artifactPaths).not.toContain('output/418-整车系统限制.shacl-report.ttl')

    // 2) Fresh ABox + fresh SHACL report -> still ignores SHACL report and binds only ABox TTL
    onChildAction = async () => {
      await writeFile(outputTtl, '<urn:a> <urn:b> <urn:c2> .\n', 'utf8')
      await writeFile(shaclReportTtl, '<urn:r> <urn:p> <urn:o2> .\n', 'utf8')
    }
    const freshWithReport = await runtime.executeSkill(ttlNode, stageContext, () => Promise.resolve())
    expect(freshWithReport.bindings).toMatchObject({ ttlPath: 'output/418-整车系统限制.ttl' })
    expect(freshWithReport.artifactPaths).toEqual(['output/418-整车系统限制.ttl'])

    // 3) Ambiguous second real ABox TTL -> fails fast in wf-3/ttl before authorize-upload
    onChildAction = async () => {
      await writeFile(join(workspace.root, 'output', 'other-project.ttl'), '<urn:x> <urn:y> <urn:z> .\n', 'utf8')
      await writeFile(outputTtl, '<urn:a> <urn:b> <urn:c3> .\n', 'utf8')
    }
    await expect(runtime.executeSkill(ttlNode, stageContext, () => Promise.resolve()))
      .rejects.toMatchObject({ code: MODELING_ERROR_CODES.WORKFLOW_BLOCKED })
  })

  it('executes relations-query deterministically on Host without spawning a read-only LLM subagent', async () => {
    const workspace = await projectFixture()
    cleanup.push(() => workspace.cleanup())
    const skillRoot = await mkdtemp(join(tmpdir(), 'modeling-relations-query-skill-'))
    cleanup.push(() => rm(skillRoot, { recursive: true, force: true }))
    const scriptsDir = join(skillRoot, 'scripts')
    await mkdir(scriptsDir, { recursive: true })
    await writeFile(join(scriptsDir, 'query_relations.py'), [
      'import json, sys',
      'from pathlib import Path',
      'out_idx = sys.argv.index("--output") + 1',
      'stem = Path(sys.argv[out_idx])',
      'payload = {',
      '  "requirements": [{"req_id": "R1", "req_name": "Req 1"}, {"req_id": "R2", "req_name": "Req 2"}],',
      '  "requirement_relations": [',
      '    {"from_req_id": "R1", "to_req_id": "R2", "rel_type": "数据依赖", "subtype": "priority", "is_inferred": False},',
      '    {"from_req_id": "R2", "to_req_id": "R1", "rel_type": "冲突关系", "subtype": "write_conflict", "is_inferred": True},',
      '  ],',
      '}',
      '(stem.parent / (stem.name + ".json")).write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")',
      '(stem.parent / (stem.name + ".ttl")).write_text("# mock ttl\\n", encoding="utf-8")',
    ].join('\n'), 'utf8')

    const startActivation = vi.fn()
    const ctx = new Context()
    ctx.reflect.provide('workingDirectory', { get: () => workspace.root })
    ctx.reflect.provide('skills', {
      get: () => Promise.resolve({
        name: 'relations-query', content: 'relations-query fixture', resourceBase: { kind: 'directory', path: skillRoot },
      }),
    })
    ctx.reflect.provide('agents', { get: () => undefined })
    ctx.reflect.provide('subagents', { on: () => () => {}, startActivation })
    ctx.reflect.provide('tools', { schemas: () => [], restrict: () => () => {} })
    const guard = new ModelingWorkspaceGuard(workspace.projects, { get: () => workspace.root } as never)
    const auth = new ModelingHitlAuthorization(workspace.projects)
    const runtime = new HarnessWorkflowRuntime(
      ctx, workspace.projects, workspace.versions, guard, auth,
      { repoUrl: 'http://127.0.0.1:7200', repoId: 'test011' },
      name => builtinSkillContracts.get(name),
      () => 4,
    )
    cleanup.push(() => runtime.close())
    const queryNode = {
      kind: 'skill', nodeId: 'query', label: 'relations-query', skillName: skillNameSchema.parse('relations-query'),
    } as const
    const runCheckpoint = workflowRunCheckpointSchema.parse({
      recordSchemaVersion: 1, runId: 'run-query-test', sessionId: 'session-query', parentToolCallId: 'call-query',
      projectId: workspace.projectId, workflowId: 'wf-3', workflowVersion: '1.0.0', status: 'running',
      rootArgs: {}, stages: {}, dialogueTurns: [], gateResults: [], deliverables: [], updatedAt: '2026-12-13T00:00:00.000Z',
    })
    const outcome = await runtime.executeSkill(queryNode, {
      run: runCheckpoint, project: workspace.projects.get(workspace.projectId),
      stagePath: 'wf-3/query', values: { repoUrl: 'http://127.0.0.1:7200', repoId: 'test011' }, signal: workspace.signal,
    }, () => Promise.resolve())

    expect(startActivation).not.toHaveBeenCalled()
    expect(outcome.childSessionId).toBeUndefined()
    expect(outcome.exitCode).toBe(0)
    expect(outcome.artifactPaths).toEqual(['output/relations.json', 'output/relations.ttl'])
    expect(outcome.bindings).toEqual({ 'relations-json': 'output/relations.json', 'relations-ttl': 'output/relations.ttl' })
    expect(outcome.summary).toContain('节点数：2；关系总数：2（显式 1，推理 1）')
    expect(outcome.summary).toContain('冲突关系 / write_conflict')
    expect((await readFile(join(workspace.root, 'output', 'relations.ttl'), 'utf8')).trim()).toBe('# mock ttl')
    expect(summarizeRelationsReport({ repoUrl: 'http://localhost:7200', repoId: 'r' }, '{bad', ['output/relations.json']))
      .toContain('http://localhost:7200 / r')
  })
})
