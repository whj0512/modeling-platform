/** Exercises portable protocol boundaries and the documented legacy Skill catalog. */
import { describe, expect, it } from 'vitest'

import {
  MODELING_ERROR_CODES, MODELING_RPC_ENDPOINTS, MODELING_STREAM_ROUTES, MODELING_UPLOAD_ROUTES,
  auditRecordSchema, authorizationScopeTokenPayloadSchema, buildModelingResourceUri,
  graphdbSyncRecordSchema, isValidKebabSkillName, modelingProjectRecordSchema, normalizeToKebabName,
  parseModelingResourceUri, projectSnapshotManifestSchema, promptTemplateSpecSchema,
  skillFolderRecordSchema, skillMetaRecordSchema, templateCompileDraftSchema, workflowDefinitionSchema,
  workflowEdgeSchema, workflowNodeSchema, workflowRunCheckpointSchema,
} from '../src/index.ts'

const names = [
  ['requirement_chunk_segment', 'requirement-chunk-segment'],
  ['requirement_chunk_extract', 'requirement-chunk-extract'],
  ['requirement_itemizer', 'requirement-itemizer'],
  ['requirement_context_parse', 'requirement-context-parse'],
  ['requirement_environment', 'requirement-environment'],
  ['requirement_externalScenario', 'requirement-external-scenario'],
  ['requirement_constraint', 'requirement-constraint'],
  ['requirement_dialogMap', 'requirement-dialog-map'],
  ['requirement_dsl_alignment', 'requirement-dsl-alignment'],
  ['requirement_to_testcase', 'requirement-to-testcase'],
  ['dsl_to_ttl', 'dsl-to-ttl'],
  ['graphdb_upload', 'graphdb-upload'],
  ['relation_inference', 'relation-inference'],
  ['relations_query', 'relations-query'],
  ['requirement_analysis_pipeline', 'requirement-analysis-pipeline'],
  ['requirement_to_ontology', 'requirement-to-ontology'],
] as const

const now = '2026-12-04T00:00:00Z'
const version = { recordSchemaVersion: 1 }
const io = { inputs: [], outputs: [], params: {} }
const node = { kind: 'skill', nodeId: 'stage-1', label: 'Read', skillName: 'requirement-itemizer' }
const project = { projectId: 'project-1' }
const hash = 'a'.repeat(64)

describe('Phase 0 protocol', () => {
  it.each(names)('normalizes legacyId %s to %s', (legacyId, name) => {
    expect(normalizeToKebabName(legacyId)).toBe(name)
    expect(isValidKebabSkillName(name)).toBe(true)
    expect(isValidKebabSkillName(legacyId)).toBe(false)
  })

  it.each([
    'dsh-resource://modeling/workflow-run/run-1',
    'dsh-resource://modeling/graph/project-1',
    'dsh-resource://modeling/rtm/project-1',
    'dsh-resource://modeling/rtm/project-1?feature=%E5%8A%9F%E8%83%BD%2F%E5%AD%90%E9%A1%B9',
    'dsh-resource://modeling/diff/project-1?left=src%2Fold.dsl&right=src%2Fnew.dsl&mode=text',
  ])('round-trips %s', (uri) => {
    const address = parseModelingResourceUri(uri)
    expect(address).toBeDefined()
    if (address !== undefined) expect(buildModelingResourceUri(address)).toBe(uri)
  })

  it.each([
    'https://modeling/graph/project-1',
    'dsh-resource://modeling/graph/%2e%2e',
    'dsh-resource://modeling/workflow-run/%E0%A4%A',
    'dsh-resource://modeling/workflow-run/run%2Fchild',
    'dsh-resource://modeling/workflow-run/run?kind=graph',
    'dsh-resource://modeling/rtm/proj?feature=a&feature=b',
    'dsh-resource://modeling/diff/proj?left=a&right=b&mode=other',
  ])('rejects malformed or foreign URI %s', (uri) => {
    expect(parseModelingResourceUri(uri)).toBeUndefined()
  })

  it.each([
    ['skill folder', skillFolderRecordSchema, { ...version, folderId: 'root', parentId: null, name: 'Root', order: 0 }, { parentId: false }],
    ['skill metadata', skillMetaRecordSchema, {
      ...version, skillName: 'requirement-itemizer', folderId: 'root', displayName: 'Skill',
      ioContract: io, securityLevel: 'read-only', status: 'active', customRelations: [], importedAt: now,
    }, { skillName: 'legacy_name' }],
    ['workflow definition', workflowDefinitionSchema, {
      ...version, workflowId: 'wf', version: '1.0.0', label: 'Workflow', status: 'draft',
      nodes: [node], edges: [], exposedContract: io, subWorkflowRefs: [],
    }, { status: 'unknown' }],
    ['workflow node', workflowNodeSchema, node, { kind: 'arbitrary' }],
    ['workflow edge', workflowEdgeSchema, { fromNodeId: 'first', toNodeId: 'second' }, { toNodeId: '' }],
    ['workflow checkpoint', workflowRunCheckpointSchema, {
      ...version, ...project, runId: 'run', sessionId: 'root', parentToolCallId: 'tool-1',
      workflowId: 'wf', workflowVersion: '1.0.0', status: 'running', rootArgs: {}, stages: {},
      dialogueTurns: [], gateResults: [], deliverables: [], updatedAt: now,
    }, { status: 'awaiting-hitl' }],
    ['template', promptTemplateSpecSchema, {
      ...version, templateId: 'tmpl', slashName: 'read-model', label: 'Template', aliases: [], targetKind: 'skill',
      targetId: 'requirement-itemizer', autoContextBindings: [], userSlots: [], immutableGuardrails: [],
      expectedArtifacts: [], promptBodyTemplate: 'Read', source: 'builtin',
    }, { slashName: 'readModel' }],
    ['template draft', templateCompileDraftSchema, { templateId: 'tmpl', workspaceRoot: 'E:/project', slots: {} }, { slots: [] }],
    ['project', modelingProjectRecordSchema, {
      ...version, ...project, workspaceRoot: 'E:/project', activeBaselineId: null, baselines: [], readonlyBaselinePaths: [],
    }, { recordSchemaVersion: 2 }],
    ['snapshot', projectSnapshotManifestSchema, {
      ...version, ...project, baselineId: 'baseline', snapshotId: 'snapshot', createdAt: now,
      trigger: 'manual-rollback', scope: { kind: 'feature', featureDir: 'feature-a' },
      files: { 'feature-a/Environment.dsl': { sha256: hash, size: 32 } },
    }, { files: { '../Environment.dsl': { sha256: hash, size: 0 } } }],
    ['GraphDB sync', graphdbSyncRecordSchema, {
      ...version, snapshotId: 'snapshot', ttlSha256: hash, repoUrl: 'http://localhost:7200', repoId: 'graph', syncedAt: now,
    }, { ttlSha256: 'invalid' }],
    ['audit', auditRecordSchema, {
      ...version, ...project, auditId: 'audit', sessionId: 'root', timestamp: now, category: 'gate',
      actor: 'system', targetResource: 'alignment', scopeSummary: '', decision: 'passed', details: {},
    }, { category: 'graphdb_auth' }],
    ['scope token', authorizationScopeTokenPayloadSchema, {
      runId: 'run', repoUrl: 'http://localhost:7200', repoId: 'graph', operationScope: 'append-abox', expiresAt: now,
    }, { operationScope: '*' }],
  ] as const)('accepts valid %s and rejects its invalid boundary', (_name, schema, valid, invalid) => {
    expect(schema.safeParse(valid).success).toBe(true)
    expect(schema.safeParse({ ...valid, ...invalid }).success).toBe(false)
  })

  it('rejects malformed values across all endpoint envelope schemas', () => {
    const failure = { ok: false, error: { code: MODELING_ERROR_CODES.INVALID_INPUT, message: 'Invalid input', details: {} } }
    for (const { request, response } of Object.values(MODELING_RPC_ENDPOINTS)) {
      expect(request.safeParse(null).success).toBe(false)
      expect(response.safeParse(failure).success).toBe(true)
      expect(response.safeParse({ ok: true }).success).toBe(false)
    }
    for (const schema of [...Object.values(MODELING_STREAM_ROUTES), ...Object.values(MODELING_UPLOAD_ROUTES)]) {
      expect(schema.safeParse(failure).success).toBe(true)
      expect(schema.safeParse({ ok: true }).success).toBe(false)
    }
    expect(MODELING_RPC_ENDPOINTS['modeling.ping'].response.parse({ ok: true, value: { message: 'pong' } })).toEqual({
      ok: true, value: { message: 'pong' },
    })
  })
})
