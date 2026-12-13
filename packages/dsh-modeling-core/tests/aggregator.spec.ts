/** REG-07 covers workspace aggregation, synchronization drift and stream lifecycle. */
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdir, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { Peer } from '@deepseek-ai/dsh-client-connection'
import type { ConnectionFetchRoute } from '@deepseek-ai/dsh-client-connection'
import { buildModelingResourceUri, MODELING_ERROR_CODES, parseModelingResourceUri } from '@modeling/dsh-modeling-protocol'
import { describe, expect, it, vi } from 'vitest'
import { ModelingArtifactAggregator } from '../src/artifacts/aggregator-service.ts'
import { ModelingDomainPackRegistry, registerDomainPackRoutes } from '../src/domain-packs/registry.ts'
import { GraphdbG6Service } from '../src/ontology-graph/graphdb-g6-service.ts'
import { registerDslRoutes } from '../src/transport/dsl-routes.ts'
import { registerGraphRoutes } from '../src/transport/graph-routes.ts'
import { registerArtifactRoutes } from '../src/transport/resource-stream.ts'
import { ModelingHostTransport } from '../src/transport/rpc-bridge.ts'
import { projectFixture } from './project-fixture.ts'

const destination = { repoUrl: 'http://localhost:7200', repoId: 'fixtures' }
const requirement = {
  requirement_id: 'REQ-1', source_location: { section: '1', start_line: 3, end_line: 3 }, source_text: 'Source',
  requirement_type: 'ui', responsibility_scope: 'current_system', preconditions: [], trigger: '', expected_results: ['OK'],
  evidence: [{ expected_result: 'OK', source_quote: 'Source', start_line: 3, end_line: 3 }],
  testability: 'testable', inferred: false, reason: '',
}
const scope = { kind: 'project' } as const

async function put(root: string, path: string, content: string) {
  const target = join(root, path)
  await mkdir(dirname(target), { recursive: true })
  await writeFile(target, content)
}

describe('REG-07 workbench and graph resource', () => {
  it('joins requirements within their own features and lists real and missing linked files', async () => {
    const { projects, versions, root, projectId, signal, cleanup } = await projectFixture()
    try {
      const graph = new GraphdbG6Service(projects, versions, destination)
      const service = new ModelingArtifactAggregator(projects, versions, graph)
      const requirements = JSON.stringify({ feature_id: 'Feature-A', source: { path: '需求.md' }, requirements: [requirement] })
      await Promise.all([
        put(root, '模块/甲/requirements.json', requirements),
        put(root, '模块/甲/需求.md', 'Source'),
        put(root, '模块/甲/Statecharts/状态.dsl', 'Statechart 状态 {}'),
        put(root, '模块/甲/requirement_dsl_map.json', JSON.stringify({ coverage: [{
          requirement_id: 'REQ-1', status: 'partial', assertions: ['OK'], uncovered_assertions: ['uncovered'], reason: 'review',
          artifacts: ['Statecharts/状态.dsl#开始', 'DialogMaps/尚未生成.dsl#页面'],
        }] })),
        put(root, '乙/requirement.json', requirements),
        put(root, '乙/Environment.dsl', 'Environment { }'),
        put(root, 'output/skip/requirements.json', requirements),
        put(root, '模块/甲/alignment_backup/20261206T014702851/Statecharts/旧状态.dsl', 'Statechart 旧状态 {}'),
        put(root, '_staging/418/Environment.dsl', 'Environment { }'),
      ])
      const snapshot = await service.workbench(projectId, signal)
      expect(snapshot.summary).toEqual({
        featureCount: 2, requirementCount: 2, testableCount: 2, coveredCount: 0, partialCount: 1, missingCount: 0, dslFileCount: 2,
      })
      expect(snapshot.features.find(row => row.featureDir === '模块/甲')).toMatchObject({
        featureId: 'Feature-A', source: { path: '模块/甲/需求.md' },
        requirements: [{ coverage: { status: 'partial', artifacts: [
          { relPath: '模块/甲/Statecharts/状态.dsl', anchor: '开始', dimension: 'SC', exists: true },
          { relPath: '模块/甲/DialogMaps/尚未生成.dsl', anchor: '页面', dimension: 'UI', exists: false },
        ] } }],
      })
      expect(snapshot.features.find(row => row.featureDir === '乙')?.requirements[0]?.coverage).toBeNull()
      expect(snapshot.warnings).toEqual([])
      expect(snapshot.graphdbSyncStatus.status).toBe('never-synced')
    } finally {
      await cleanup()
    }
  })

  it('compares snapshots using immutable objects, exposes alignment notes and recognizes chunk renames', async () => {
    const { projects, versions, root, projectId, signal, cleanup } = await projectFixture()
    try {
      const graph = new GraphdbG6Service(projects, versions, destination)
      const service = new ModelingArtifactAggregator(projects, versions, graph)
      const index = (path: string) => JSON.stringify({
        chunks: [{ chunk_id: 'C-1', chunk_type: 'functional_requirement', title: 'A', source_relative_path: path }],
      })
      await put(root, 'chunks.json', index('A.md'))
      await put(root, 'A.md', 'Version one')
      await put(root, 'F/Environment.dsl', 'Environment { Human Before; }\n')
      const left = await versions.createSnapshot(projectId, 'manual', scope, signal)
      await rename(join(root, 'A.md'), join(root, 'Renamed.md'))
      await put(root, 'chunks.json', index('Renamed.md'))
      await put(root, 'F/Environment.dsl', 'Environment { Human After; }\n')
      await put(root, 'F/alignment_changes.md', 'Revised')
      const right = await versions.createSnapshot(projectId, 'manual', scope, signal)
      await put(root, 'F/Environment.dsl', 'Environment {}')
      const selection = { projectId, left: left.snapshotId, right: right.snapshotId }
      const text = await service.diff({ ...selection, mode: 'text' }, signal)
      expect(text.comparison.modified).toEqual(['F/Environment.dsl'])
      expect(text.documents[0]).toMatchObject({ alignmentChangesPath: 'F/alignment_changes.md' })
      expect(text.documents[0]?.unified).toContain('+Environment { Human After; }')
      const chunks = await service.diff({ ...selection, mode: 'chunks' }, signal)
      expect(chunks.chunks).toEqual([{ kind: 'renamed', before: 'A.md', after: 'Renamed.md' }])
      const address = { ...selection, kind: 'diff' as const, mode: 'text' as const, relPath: 'F/Environment.dsl' }
      expect(parseModelingResourceUri(buildModelingResourceUri(address))).toEqual(address)
    } finally {
      await cleanup()
    }
  })

  it('delivers committed status changes over the exact SSE route and disposes watchers and routes', async () => {
    const { projects, versions, root, projectId, signal, cleanup } = await projectFixture()
    const ctx = new Context()
    const browserPeer = new Peer(ctx, { principal: { kind: 'owner' } })
    const routes = new Map<string, ConnectionFetchRoute>()
    const unsubscribe = vi.spyOn(projects, 'subscribe')
    const notify = new EventEmitter<{ change: [string, string]; error: [Error] }>()
    const watcher = Object.assign(notify, { close: vi.fn(() => { notify.removeAllListeners() }) })
    const graph = new GraphdbG6Service(projects, versions, destination)
    const service = new ModelingArtifactAggregator(projects, versions, graph, (_root, change) => {
      notify.on('change', change)
      return watcher
    })
    const registry = new ModelingDomainPackRegistry(projects)
    const plugin = ctx.plugin((pluginCtx) => {
      const transport = new ModelingHostTransport(pluginCtx, { browserPeer, fetch: {
        register(route) {
          if (routes.has(route.path)) throw new Error('Duplicate route')
          routes.set(route.path, route)
          return async () => { routes.delete(route.path) }
        },
      } })
      registerArtifactRoutes(transport, service, {
        get() { throw new Error('Unexpected workflow request') },
        subscribe() { throw new Error('Unexpected workflow subscription') },
      })
      registerDomainPackRoutes(transport, registry)
      registerDslRoutes(transport, projects)
      registerGraphRoutes(transport, graph)
    })
    await plugin.await()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const path = '/api/modeling/stream/resource'
      const route = routes.get(path)
      if (route === undefined) throw new Error('Resource route was not installed')
      const controller = new AbortController()
      const address = buildModelingResourceUri({ kind: 'graph', projectId })
      const url = 'http://localhost' + path + '?' + new URLSearchParams({ address }).toString()
      const response = await route.fetch(new Request(url, { signal: controller.signal }))
      const reader = response.body?.getReader()
      if (reader === undefined) throw new Error('No SSE body')
      const next = async () => new TextDecoder().decode((await reader.read()).value)
      expect(await next()).toContain('"status":"never-synced"')
      await put(root, 'model.ttl', 'ttl')
      const version = await versions.createSnapshot(projectId, 'ttl-generated', scope, signal)
      await projects.recordGraphdbSync(projectId, {
        ...destination, recordSchemaVersion: 1, snapshotId: version.snapshotId, ttlPath: 'model.ttl',
        ttlSha256: createHash('sha256').update('ttl').digest('hex'), syncedAt: version.createdAt,
      }, signal)
      await vi.advanceTimersByTimeAsync(299)
      expect(vi.getTimerCount()).toBe(1)
      await vi.advanceTimersByTimeAsync(1)
      expect(await next()).toContain('"status":"synced"')
      await put(root, 'Environment.dsl', 'Environment {}')
      notify.emit('change', 'change', 'Environment.dsl')
      await versions.createSnapshot(projectId, 'post-align', scope, signal)
      expect(vi.getTimerCount()).toBe(1)
      await vi.advanceTimersByTimeAsync(300)
      expect(await next()).toContain('"status":"stale"')
      notify.emit('change', 'change', 'Environment.dsl')
      controller.abort()
      expect((await reader.read()).done).toBe(true)
      expect(watcher.close).toHaveBeenCalledOnce()
      expect(notify.listenerCount('change')).toBe(0)
      expect(vi.getTimerCount()).toBe(0)
      expect(unsubscribe).toHaveBeenCalledOnce()
      expect(routes.has('/api/modeling.graph.queryGraphdb')).toBe(true)
      expect(routes.has('/api/modeling.dsl.toGraph')).toBe(true)
    } finally {
      vi.useRealTimers()
      await plugin.dispose()
      await browserPeer.dispose()
      await cleanup()
    }
    expect(routes.size).toBe(0)
  })

  it('keeps the domain selection durable and drops descriptors on unregister', async () => {
    const { projects, projectId, signal, cleanup } = await projectFixture()
    try {
      const registry = new ModelingDomainPackRegistry(projects)
      const pack = {
        id: 'test-pack', name: 'Test pack', grammarValidator: 'requirement-constraint',
        tboxPaths: ['domain.ttl'], shaclPaths: ['shapes.ttl'], relationTaxonomy: {}, defaultGuardrails: ['Read-only originals'],
      }
      const dispose = registry.register(pack)
      expect(await registry.select(projectId, pack.id, signal)).toEqual({ packs: [pack], selected: pack })
      expect(projects.get(projectId).domainPackId).toBe(pack.id)
      dispose()
      dispose()
      expect(registry.list(projectId)).toEqual({ packs: [], selected: null })
      await expect(registry.select(projectId, 'absent', signal)).rejects.toMatchObject({ code: MODELING_ERROR_CODES.NOT_FOUND })
      const reinstall = registry.register(pack)
      expect(registry.list(projectId).selected).toEqual(pack)
      await registry.select(projectId, null, signal)
      expect(projects.get(projectId)).not.toHaveProperty('domainPackId')
      reinstall()
    } finally {
      await cleanup()
    }
  })
})
