/** Check registry conventions and ensure branded IDs survive endpoint inference. */
import { describe, expect, expectTypeOf, it } from 'vitest'
import type { z } from 'zod'

import {
  MODELING_ERROR_CODES, MODELING_RPC_ENDPOINTS, MODELING_STREAM_ROUTES, MODELING_UPLOAD_ROUTES,
  modelingErrorCodeSchema, workflowRunCheckpointSchema,
} from '../src/index.ts'
import type {
  AuditId, BaselineId, ModelingRpcRequest, ProjectId, RunId, SkillName, SnapshotId, WorkflowId,
} from '../src/index.ts'

describe('Modeling boundary contracts', () => {
  it('retains distinct branded IDs and readonly requests across the wire', () => {
    type Id = AuditId | BaselineId | ProjectId | RunId | SkillName | SnapshotId | WorkflowId
    expectTypeOf<string>().not.toExtend<Id>()
    expectTypeOf<ModelingRpcRequest<'modeling.workflows.cancelRun'>>().toEqualTypeOf<Readonly<{ runId: RunId }>>()
    expectTypeOf<ModelingRpcRequest<'modeling.projects.rollbackSnapshot'>['snapshotId']>().toEqualTypeOf<SnapshotId>()
    expectTypeOf<ProjectId>().not.toExtend<WorkflowId>()
    expectTypeOf<WorkflowId>().not.toExtend<RunId>()
  })

  it('derives unique kebab-case wire codes from uppercase keys', () => {
    const entries = Object.entries(MODELING_ERROR_CODES)
    expect(new Set(Object.values(MODELING_ERROR_CODES)).size).toBe(entries.length)
    for (const [key, value] of entries) {
      expect(key).toMatch(/^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/)
      expect(value).toBe('modeling/' + key.toLowerCase().replaceAll('_', '-'))
      expect(modelingErrorCodeSchema.parse(value)).toBe(value)
      expect(modelingErrorCodeSchema.safeParse(key).success).toBe(false)
    }
  })

  it('keeps unary, stream and upload contracts distinct and rejects malformed failure frames', () => {
    expect(MODELING_RPC_ENDPOINTS).toHaveProperty(['modeling.templates.compileAndPreparePrompt'])
    expect(Object.keys(MODELING_RPC_ENDPOINTS)).not.toContain('modeling.templates.compileAndDispatch')
    for (const name of Object.keys(MODELING_RPC_ENDPOINTS)) {
      expect(name).toMatch(/^modeling\.(?:ping|[a-z][a-zA-Z0-9]*\.[a-z][a-zA-Z0-9]*)$/)
    }
    for (const [kind, routes] of [['stream', MODELING_STREAM_ROUTES], ['upload', MODELING_UPLOAD_ROUTES]] as const) {
      const registry: Readonly<Record<string, z.ZodType>> = routes
      for (const [path, schema] of Object.entries(registry)) {
        expect(path.split('/').slice(0, -1)).toEqual(['', 'api', 'modeling', kind])
        expect(path.split('/').at(-1)).toMatch(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/)
        const error = { code: MODELING_ERROR_CODES.INVALID_INPUT, message: 'Invalid', details: {} }
        expect(schema.parse({ ok: false, error })).toEqual({ ok: false, error })
        expect(schema.safeParse({ ok: false, error: { ...error, code: 'invalid' } }).success).toBe(false)
      }
    }
  })

  it('INV-07 accepts a pending decision only on the matching suspended checkpoint', () => {
    const updatedAt = '2026-12-05T00:00:00.000Z'
    const pendingHitl = {
      gateId: 'check', stagePath: 'wf/check', createdAt: updatedAt, kind: 'confirm',
      scopeDetail: { kind: 'confirm', summary: 'Continue?' },
    }
    const run = {
      recordSchemaVersion: 1, runId: 'run', workflowId: 'wf', projectId: 'project', workflowVersion: '1',
      sessionId: 'root', parentToolCallId: 'call', rootArgs: {}, stages: {}, dialogueTurns: [], gateResults: [],
      deliverables: [], updatedAt, status: 'awaiting-hitl', pendingHitl,
    }
    expect(workflowRunCheckpointSchema.parse(run)).toEqual(run)
    for (const patch of [
      { status: 'running' }, { status: 'awaiting_hitl' }, { recordSchemaVersion: 2 },
      { pendingHitl: { ...pendingHitl, kind: 'graphdb-auth' } },
    ]) expect(workflowRunCheckpointSchema.safeParse({ ...run, ...patch }).success).toBe(false)
  })
})
