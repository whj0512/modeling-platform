/** G6 projection tests against deterministic SPARQL HTTP responses. */
import { createHash } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  g6GraphResponseSchema, graphdbG6QuerySchema, MODELING_ERROR_CODES, REQUIREMENT_ONTOLOGY_NS as ns, snapshotIdSchema,
} from '@modeling/dsh-modeling-protocol'
import { describe, expect, it, vi } from 'vitest'
import { GraphdbG6Service } from '../src/ontology-graph/graphdb-g6-service.ts'
import { projectFixture } from './project-fixture.ts'

const repository = { repoUrl: 'http://localhost:7200', repoId: 'projection' }
const a = 'urn:test:a'
const b = 'urn:test:b'
const c = 'urn:test:c'
const d = 'urn:test:d'
const predicate = ns + 'dependsOn'
const uri = (value: string) => ({ type: 'uri', value })
const literal = (value: string) => ({ type: 'literal', value })
const edge = (source: string, target: string) => ({ source: uri(source), target: uri(target), predicate: uri(predicate) })
const sparql = (rows: readonly unknown[]) => Response.json({ head: {}, results: { bindings: rows } })

describe('Phase 6A GraphDB projection', () => {
  it('makes zero requests before upload and rejects external and injection-shaped filters', async () => {
    const { projects, versions, projectId, signal, cleanup } = await projectFixture()
    try {
      const http = vi.fn<typeof fetch>()
      const service = new GraphdbG6Service(projects, versions, repository, 1000, http)
      const req = graphdbG6QuerySchema.parse({ projectId })
      expect(await service.query(req, signal)).toMatchObject({ nodes: [], edges: [], meta: { syncStatus: { status: 'never-synced' } } })
      await expect(service.query({ ...req, predicates: [ns + 'rel> ?s ?p ?o'] }, signal))
        .rejects.toMatchObject({ code: MODELING_ERROR_CODES.INVALID_INPUT })
      await expect(service.query({ ...req, nodeTypes: ['https://other.test/Type'] }, signal))
        .rejects.toMatchObject({ code: MODELING_ERROR_CODES.INVALID_INPUT })
      expect(http).not.toHaveBeenCalled()
    } finally {
      await cleanup()
    }
  })

  it('queries both directions and datasets, merges provenance, truncates results and links a chunk', async () => {
    const { projects, versions, projectId, root, signal, cleanup } = await projectFixture()
    try {
      await writeFile(join(root, '功能.md'), 'source')
      await writeFile(join(root, 'chunks.json'), JSON.stringify({ chunks: [
        { chunk_id: 'Req-1', title: '功能', chunk_type: 'functional_requirement', source_relative_path: '功能.md' },
      ] }))
      await writeFile(join(root, 'abox.ttl'), 'ABox')
      const snapshot = await versions.createSnapshot(projectId, 'ttl-generated', { kind: 'project' }, signal)
      await projects.recordGraphdbSync(projectId, {
        recordSchemaVersion: 1, snapshotId: snapshot.snapshotId, ttlSha256: createHash('sha256').update('ABox').digest('hex'),
        ttlPath: 'abox.ttl', ...repository, syncedAt: '2026-01-01T00:00:00.000Z',
      }, signal)
      const queries: string[] = []
      const http = vi.fn<typeof fetch>((target, init) => {
        expect(target).toEqual(new URL('http://localhost:7200/repositories/projection'))
        expect(init?.method).toBe('POST')
        expect(init?.redirect).toBe('error')
        const params = init?.body
        if (!(params instanceof URLSearchParams)) throw new Error('Expected SPARQL form')
        const query = params.get('query') ?? ''
        const inferred = params.get('infer') === 'true'
        queries.push(query)
        expect(query).toMatch(/^SELECT /)
        if (query.includes('SELECT DISTINCT ?source')) {
          expect(inferred).toBe(query.includes('FROM <http://www.ontotext.com/implicit>'))
          expect(query).toContain('UNION')
          expect(query).toContain('?source ?predicate ?focus')
          if (query.includes('VALUES ?focus { <urn:test:a> }')) {
            return Promise.resolve(sparql(inferred ? [edge(a, b)] : [edge(a, b), edge(c, a)]))
          }
          return Promise.resolve(sparql(inferred ? [edge(d, b)] : []))
        }
        if (query.includes('SELECT DISTINCT ?node ?type')) {
          return Promise.resolve(sparql([a, b, c, d].map(value => ({
            node: uri(value), type: uri(ns + (value === d ? 'Other' : 'Requirement')),
          }))))
        }
        if (query.includes('SELECT DISTINCT ?node ?predicate ?value')) {
          return Promise.resolve(sparql([
            { node: uri(a), predicate: uri(ns + 'identifier'), value: literal('Req-1') },
            ...Array.from({ length: 201 }, (_, index) => ({
              node: uri(a), predicate: uri(ns + 'value'), value: literal(String(index)),
            })),
          ]))
        }
        expect(query).toContain('"Req-1"')
        return Promise.resolve(sparql([{ node: uri(a) }]))
      })
      const service = new GraphdbG6Service(projects, versions, repository, 1000, http)
      const req = graphdbG6QuerySchema.parse({ projectId, root: 'Req-1', depth: 2, edgeLimit: 3, nodeLimit: 5 })
      const result = g6GraphResponseSchema.parse(await service.query(req, signal))
      expect(result.meta).toMatchObject({ root: a, syncStatus: { status: 'synced' }, nodeCount: 4, edgeCount: 3, propertiesTruncated: true })
      expect(result.nodes[0]?.data).toMatchObject({ sourcePath: '功能.md', identifier: 'Req-1' })
      expect(result.edges.map(item => item.data.origin)).toEqual(['both', 'explicit', 'inferred'])
      expect(result.edges[0]).toMatchObject({ id: createHash('sha256').update([a, predicate, b].join('\x1f')).digest('hex') })
      expect(result.edges[0]?.style.lineDash).toBeUndefined()
      expect(result.edges[2]?.style.lineDash).toEqual([6, 4])
      expect(queries.some(query => query.includes('<urn:test:b> <urn:test:c>'))).toBe(true)
      const filtered = await service.query({ ...req, nodeTypes: [ns + 'Requirement'], includeProperties: false }, signal)
      expect(filtered.nodes.map(item => item.id)).toEqual([a, b, c])
      expect(filtered.edges).toHaveLength(2)
      expect(filtered.nodes[0]?.data.properties).toEqual({})
      expect((await service.query({ ...req, edgeLimit: 1, nodeLimit: 2 }, signal)).meta.truncated).toBe(true)
    } finally {
      await cleanup()
    }
  })

  it('reports a typed remote failure and uses the confirmed upload destination after a configuration change', async () => {
    const { projects, versions, projectId, signal, cleanup } = await projectFixture()
    try {
      await projects.recordGraphdbSync(projectId, {
        recordSchemaVersion: 1, snapshotId: snapshotIdSchema.parse('snap-existing'), ttlSha256: 'b'.repeat(64),
        ...repository, syncedAt: '2026-01-01T00:00:00.000Z',
      }, signal)
      await projects.save({ ...projects.get(projectId), graphdbConfig: { ...repository, repoId: 'never-uploaded' } })
      const http = vi.fn<typeof fetch>(() => Promise.resolve(new Response(null, { status: 503 })))
      const service = new GraphdbG6Service(projects, versions, repository, 1000, http)
      await expect(service.query(graphdbG6QuerySchema.parse({ projectId }), signal))
        .rejects.toMatchObject({ code: MODELING_ERROR_CODES.GRAPHDB_UNAVAILABLE, details: { repoId: 'projection' } })
      expect(http.mock.calls[0]?.[0]).toEqual(new URL('http://localhost:7200/repositories/projection'))
      expect((await service.status(projectId, signal)).syncStatus.status).toBe('stale')
      expect((await service.status(projectId, signal)).syncStatus.driftReasons).toEqual(['local-model', 'destination'])
    } finally {
      await cleanup()
    }
  })

  it('discovers typed root nodes directly via SPARQL when root is omitted and falls back to ro:name for root lookup', async () => {
    const { projects, versions, projectId, signal, cleanup } = await projectFixture()
    try {
      await projects.recordGraphdbSync(projectId, {
        recordSchemaVersion: 1, snapshotId: snapshotIdSchema.parse('snap-existing'), ttlSha256: 'c'.repeat(64),
        ...repository, syncedAt: '2026-01-01T00:00:00.000Z',
      }, signal)
      const reqA = ns + '418_轮端扭矩限制'
      const reqB = ns + '418_转毂模式'
      const http = vi.fn<typeof fetch>((_target, init) => {
        const params = init?.body
        if (!(params instanceof URLSearchParams)) throw new Error('Expected SPARQL form')
        const query = params.get('query') ?? ''
        if (query.includes('VALUES ?type { <' + ns + 'Requirement> } ?node a ?type')) {
          return Promise.resolve(sparql([{ node: uri(reqA) }, { node: uri(reqB) }]))
        }
        if (query.includes('SELECT DISTINCT ?source')) {
          return Promise.resolve(sparql([]))
        }
        if (query.includes('SELECT DISTINCT ?node ?type')) {
          return Promise.resolve(sparql([
            { node: uri(reqA), type: uri(ns + 'Requirement') },
            { node: uri(reqB), type: uri(ns + 'Requirement') },
          ]))
        }
        if (query.includes('SELECT DISTINCT ?node ?predicate ?value')) {
          return Promise.resolve(sparql([
            { node: uri(reqA), predicate: uri(ns + 'name'), value: literal('轮端扭矩限制') },
            { node: uri(reqB), predicate: uri(ns + 'name'), value: literal('转毂模式') },
          ]))
        }
        if (query.includes('<' + ns + 'identifier>') && query.includes('"轮端扭矩限制"')) {
          return Promise.resolve(sparql([]))
        }
        if (query.includes('a <' + ns + 'Requirement> ; <' + ns + 'name>') && query.includes('"轮端扭矩限制"')) {
          return Promise.resolve(sparql([{ node: uri(reqA) }]))
        }
        if (query.includes('<' + ns + 'name>') && query.includes('"轮端扭矩限制"')) {
          return Promise.resolve(sparql([{ node: uri(reqA) }, { node: uri(ns + '418_轮端扭矩限制功能模块') }]))
        }
        return Promise.resolve(sparql([]))
      })
      const service = new GraphdbG6Service(projects, versions, repository, 1000, http)
      const roots = await service.query(graphdbG6QuerySchema.parse({
        projectId, nodeTypes: ['Requirement'],
      }), signal)
      expect(roots.nodes.map(node => node.id)).toEqual([reqA, reqB])
      expect(roots.meta.nodeCount).toBe(2)

      const byName = await service.query(graphdbG6QuerySchema.parse({
        projectId, root: '轮端扭矩限制', depth: 1,
      }), signal)
      expect(byName.meta.root).toBe(reqA)
      expect(byName.nodes.map(node => node.id)).toEqual([reqA])
    } finally {
      await cleanup()
    }
  })
})
