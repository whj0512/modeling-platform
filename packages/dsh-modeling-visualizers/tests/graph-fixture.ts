/** Small deterministic GraphDB projection with an addressable Markdown source. */
import { g6GraphResponseSchema, graphdbSyncRecordSchema } from '@modeling/dsh-modeling-protocol'
import type { G6Edge } from '@modeling/dsh-modeling-protocol'

/** Confirmed upload with a Unicode repository. */
export const record = graphdbSyncRecordSchema.parse({
  recordSchemaVersion: 1, repoUrl: 'http://localhost:7200', repoId: '需求图谱', snapshotId: 'snapshot-1',
  ttlSha256: 'a'.repeat(64), syncedAt: '2026-01-01T00:00:00.000Z',
})

/** Last confirmed sync state. */
export const synced = { status: 'synced', syncRecord: record } as const

/** @param ids - endpoint names. @param origins - statement origins. @returns validated two-node response. */
export function page(ids: readonly [string, string] = ['a', 'b'], origins: readonly G6Edge['data']['origin'][] = ['explicit']) {
  return g6GraphResponseSchema.parse({
    nodes: ids.map(id => ({
      id, type: 'circle',
      data: {
        label: id, identifier: id, name: 'Name ' + id, iri: id, description: null, type: 'Requirement', typeIri: 'urn:Requirement',
        explicitTypes: ['urn:Requirement'], inferredTypes: [], rdfTypes: ['urn:Requirement'], origin: 'explicit',
        properties: { key: [{ value: id + '-value', predicateIri: 'urn:key' }] }, sourcePath: 'source/' + id + '.md',
      },
      style: { labelText: id, label: true, size: 44, fill: '#539CD6', stroke: '#FFFFFF', lineWidth: 2, labelPlacement: 'bottom' },
    })),
    edges: origins.map((origin, i) => ({
      id: ids.join('-') + origin, source: ids[i % 2], target: ids[(i + 1) % 2], type: 'line',
      data: { relationType: 'ref', predicate: 'ref', predicateIri: 'urn:ref', origin,
        isExplicit: origin !== 'inferred', isInferred: origin !== 'explicit' },
      style: { label: true, labelText: 'ref', endArrow: true, lineWidth: 2, stroke: '#000' },
    })),
    meta: { syncStatus: synced, origin: 'all', root: null, depth: 1, truncated: false, propertiesTruncated: false, includeProperties: true,
      nodeCount: ids.length, edgeCount: origins.length, nodeLimit: 300, edgeLimit: 1000 },
  })
}
