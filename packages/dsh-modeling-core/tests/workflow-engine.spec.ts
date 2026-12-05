/** Exercises Phase 4 decisions, isolation, replay and scoped grants deterministically. */
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  MODELING_ERROR_CODES, runIdSchema, skillNameSchema, workflowDefinitionSchema, workflowRunCheckpointSchema,
} from '@modeling/dsh-modeling-protocol'
import type { PromptTemplateSpec, RunId, WorkflowDefinition, WorkflowId, WorkflowNode, WorkflowRecord,
  WorkflowRunCheckpoint } from '@modeling/dsh-modeling-protocol'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { builtinSkillContracts } from '../src/skills/builtin-contracts.ts'
import { runAuthorizedGraphdb } from '../src/tools/graphdb-guard-hook.ts'
import { builtinWorkflows } from '../src/workflows/builtin-workflows.ts'
import { ModelingHitlAuthorization } from '../src/workflows/hitl-auth.ts'
import { ModelingWorkflowEngine } from '../src/workflows/workflow-engine.ts'
import type { WorkflowRuntime } from '../src/workflows/workflow-engine.ts'
import { ModelingWorkflowService } from '../src/workflows/workflow-service.ts'
import { projectFixture } from './project-fixture.ts'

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
    lockItemization: () => Promise.resolve(),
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
  it('refreshes the itemization shortcuts of existing built-in releases without replacing their graphs', async () => {
    const f = await fixture()
    await f.catalog.seed(builtinWorkflows.map(({ definition }) => ({ definition })))
    for (const id of ['wf-1', 'wf-e2e']) expect(f.templates.get(id)?.userSlots.map(slot => slot.key)).toEqual(['source'])

    await f.catalog.seed(builtinWorkflows)
    for (const { definition } of builtinWorkflows.filter(bundle => bundle.template !== undefined)) {
      expect(f.catalog.getVersion(definition.workflowId, definition.version)).toEqual(definition)
      expect(f.templates.get(definition.workflowId)?.userSlots).toMatchObject([
        { key: 'sourceDoc', fileFormats: ['docx', 'pdf'], required: true },
        { key: 'mineruMd', fileFormats: ['md'], required: true },
      ])
    }
  })

  it('REG-02 blocks downstream test generation when deterministic alignment reports a partial match', async () => {
    const f = await fixture()
    await writeFile(join(f.workspace.root, 'alignment_result.json'), JSON.stringify({ summary: { missing: 0, partial: 1 } }))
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
    expect(run.gateResults[0]?.details.metrics).toEqual({ missing: 0, partial: 1 })
    expect(f.executeSkill).not.toHaveBeenCalled()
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
    await expect(runAuthorizedGraphdb(f.authorization, token, { ...use, repoId: 'another' }, request)).rejects.toThrow()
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
    const lockItemization = vi.fn(() => Promise.resolve())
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
            writeFile(join(directory, 'alignment_grammar_validation.json'), JSON.stringify({ passed: true })),
          ])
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
})
