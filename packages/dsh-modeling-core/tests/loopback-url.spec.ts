/** Verifies IPv4 loopback resolution and streamed relation-inference execution. */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { runIdSchema, workflowIdSchema, workflowRunCheckpointSchema } from '@modeling/dsh-modeling-protocol'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { resolveReachableLoopbackUrl, sameGraphdbRepoUrl } from '../src/projects/loopback-url.ts'
import { ModelingWorkspaceGuard } from '../src/projects/workspace-guard.ts'
import { builtinSkillContracts } from '../src/skills/builtin-contracts.ts'
import { HarnessWorkflowRuntime } from '../src/workflows/harness-runtime.ts'
import { ModelingHitlAuthorization } from '../src/workflows/hitl-auth.ts'
import { projectFixture } from './project-fixture.ts'

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close()
})

async function listenIpv4(): Promise<number> {
  const server = createServer()
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => { resolve() })
  })
  cleanup.push(() => new Promise<void>((resolve) => { server.close(() => { resolve() }) }))
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('Expected TCP address')
  return address.port
}

describe('GraphDB loopback resolution and streamed inference runner', () => {
  it('rewrites localhost to 127.0.0.1 when IPv4 accepts TCP and compares local origins equivalently', async () => {
    const port = await listenIpv4()
    const resolved = await resolveReachableLoopbackUrl(new URL('http://localhost:' + String(port) + '/repositories/requirement'))
    expect(resolved.href).toBe('http://127.0.0.1:' + String(port) + '/repositories/requirement')

    const remote = new URL('http://graphdb.internal:7200/')
    expect(await resolveReachableLoopbackUrl(remote)).toBe(remote)

    expect(sameGraphdbRepoUrl('http://localhost:7200', 'http://127.0.0.1:7200/')).toBe(true)
    expect(sameGraphdbRepoUrl('http://localhost:7200', 'http://127.0.0.1:7201')).toBe(false)
    expect(sameGraphdbRepoUrl('http://graphdb.internal:7200', 'http://127.0.0.1:7200')).toBe(false)
  })

  it('consumes localhost scope tokens, resolves reachable IPv4 for run_inference.py, and streams progress lines', async () => {
    const port = await listenIpv4()
    const skillRoot = await mkdtemp(join(tmpdir(), 'modeling-infer-skill-'))
    cleanup.push(() => rm(skillRoot, { recursive: true, force: true }))
    const scriptsDir = join(skillRoot, 'scripts')
    await mkdir(scriptsDir, { recursive: true })
    await writeFile(join(scriptsDir, 'run_inference.py'), [
      'import sys',
      'print("Preflight: ok", flush=True)',
      'print("ARGS=" + " ".join(sys.argv[1:]), flush=True)',
      'print("All rules executed.", flush=True)',
    ].join('\n'), 'utf8')

    const workspace = await projectFixture()
    cleanup.push(() => workspace.cleanup())
    const guard = new ModelingWorkspaceGuard(workspace.projects, { defaultDirectory: workspace.root, get: () => workspace.root })
    const auth = new ModelingHitlAuthorization(workspace.projects)
    const info = vi.fn()
    const fakeCtx = new Context()
    Object.defineProperty(fakeCtx, 'skills', {
      value: {
        get: (name: string) => Promise.resolve(name === 'relation-inference'
          ? { name, resourceBase: { kind: 'directory', path: skillRoot }, content: '' } : undefined),
      },
    })
    Object.defineProperty(fakeCtx, 'logger', { value: { info, error: vi.fn(), warn: vi.fn() } })

    const approvedScope = {
      repoUrl: 'http://localhost:' + String(port),
      repoId: 'requirement',
      allowedOps: ['run-inference'] as const,
      forbiddenOps: ['append-abox', 'clear-repo', 'overwrite-schema'] as const,
    }
    const runtime = new HarnessWorkflowRuntime(
      fakeCtx, workspace.projects, workspace.versions, guard, auth,
      { repoUrl: approvedScope.repoUrl, repoId: approvedScope.repoId },
      name => builtinSkillContracts.get(name), () => 8,
    )

    const runId = runIdSchema.parse('run-infer-stream')
    const tokens = auth.issueScopeToken(runId, approvedScope)
    const token = tokens.get('run-inference')
    if (token === undefined) throw new Error('Expected run-inference token')

    const checkpoint = workflowRunCheckpointSchema.parse({
      recordSchemaVersion: 1, runId, workflowId: workflowIdSchema.parse('wf-3'), workflowVersion: '1.0.0',
      projectId: workspace.projectId, sessionId: 'session', parentToolCallId: 'tool-call', status: 'running',
      rootArgs: {}, stages: {}, gateResults: [], dialogueTurns: [], deliverables: [],
      updatedAt: new Date().toISOString(),
    })

    const result = await runtime.graphdb('run-inference', approvedScope, token, {
      run: checkpoint, project: workspace.projects.get(workspace.projectId),
      stagePath: 'wf-3/infer', values: {}, signal: workspace.signal,
    })

    expect(result.exitCode).toBe(0)
    expect(result.summary).toContain('ARGS=--graphdb-url http://127.0.0.1:' + String(port) + '/ --repo requirement')
    expect(result.summary).toContain('All rules executed.')
    expect(info).toHaveBeenCalledWith('relation-inference', expect.objectContaining({ runId, line: 'Preflight: ok' }))
    expect(info).toHaveBeenCalledWith('relation-inference', expect.objectContaining({ runId, line: 'All rules executed.' }))
  })
})
