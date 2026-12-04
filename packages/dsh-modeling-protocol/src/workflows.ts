/** Versioned workflow graph, gate and resumable execution checkpoint contracts. */
import { z } from 'zod'

import { graphdbAuthorizationScopeSchema } from './audit.ts'
import { identifierSchema, jsonObjectSchema, recordSchemaVersionSchema, timestampSchema } from './common.ts'
import { projectIdSchema, runIdSchema, workflowIdSchema } from './identities.ts'
import { relativePathSchema } from './projects.ts'
import { ioContractSchema, skillNameSchema } from './skills.ts'

/** Supported gate predicates evaluated against Skill outputs. */
export const gateEvaluationRuleSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('json-expr'), artifactRelPath: relativePathSchema, expr: z.string().min(1) }).readonly(),
  z.strictObject({ kind: z.literal('exit-code'), expectedExitCode: z.int() }).readonly(),
  z.strictObject({ kind: z.literal('custom-evaluator'), evaluatorId: identifierSchema }).readonly(),
])
/** A declarative gate predicate. */
export type GateEvaluationRule = z.infer<typeof gateEvaluationRuleSchema>

/** Identifies a pinned or floating reference to a published workflow. */
export const workflowReferenceSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('pinned'), workflowId: workflowIdSchema, version: z.string().min(1) }).readonly(),
  z.strictObject({ kind: z.literal('follow-latest'), workflowId: workflowIdSchema }).readonly(),
])

/** The explicit scope of a confirmation or GraphDB authorization. */
export const hitlScopeSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('confirm'), summary: z.string().min(1) }).readonly(),
  z.strictObject({ kind: z.literal('graphdb-auth'), scope: graphdbAuthorizationScopeSchema }).readonly(),
])

const node = { nodeId: identifierSchema, label: z.string().min(1) }

/** The six supported workflow node types. */
export const workflowNodeSchema = z.discriminatedUnion('kind', [
  z.strictObject({ ...node, kind: z.literal('skill'), skillName: skillNameSchema, args: jsonObjectSchema.optional() }).readonly(),
  z.strictObject({ ...node, kind: z.literal('subworkflow'), reference: workflowReferenceSchema }).readonly(),
  z.strictObject({
    ...node, kind: z.literal('foreach'), itemsBinding: z.string().min(1), bodyNodeId: identifierSchema, concurrency: z.int().positive().optional(),
  }).readonly(),
  z.strictObject({ ...node, kind: z.literal('gate'), rule: gateEvaluationRuleSchema }).readonly(),
  z.strictObject({
    ...node, kind: z.literal('loop'), bodyNodeId: identifierSchema, until: gateEvaluationRuleSchema, maxRetries: z.int().nonnegative().optional(),
  }).readonly(),
  z.strictObject({ ...node, kind: z.literal('hitl'), request: hitlScopeSchema }).readonly(),
])
/** A workflow stage or control node. */
export type WorkflowNode = z.infer<typeof workflowNodeSchema>

/** A directed edge between nodes in one workflow definition. */
export const workflowEdgeSchema = z.strictObject({
  fromNodeId: identifierSchema,
  toNodeId: identifierSchema,
  condition: z.enum(['passed', 'blocked']).optional(),
}).readonly()
/** A directed control-flow edge. */
export type WorkflowEdge = z.infer<typeof workflowEdgeSchema>

/** Lifecycle of a stored workflow definition. */
export const workflowStatusSchema = z.enum(['draft', 'published', 'archived'])

/** Catalog metadata and current publication pointer for one workflow. */
export const workflowRecordSchema = z.strictObject({
  recordSchemaVersion: recordSchemaVersionSchema,
  workflowId: workflowIdSchema,
  label: z.string().min(1),
  status: workflowStatusSchema,
  latestPublishedVersion: z.string().min(1).optional(),
  updatedAt: timestampSchema,
}).readonly()
/** Durable workflow catalog metadata. */
export type WorkflowRecord = z.infer<typeof workflowRecordSchema>

/** A draft or immutable published workflow graph. */
export const workflowDefinitionSchema = z.strictObject({
  recordSchemaVersion: recordSchemaVersionSchema,
  workflowId: workflowIdSchema,
  version: z.string().min(1),
  label: z.string().min(1),
  status: workflowStatusSchema,
  nodes: z.array(workflowNodeSchema).readonly(),
  edges: z.array(workflowEdgeSchema).readonly(),
  exposedContract: ioContractSchema,
  subWorkflowRefs: z.array(workflowReferenceSchema).readonly(),
  promptTemplateId: identifierSchema.optional(),
}).readonly()
/** Persisted workflow graph of a particular version. */
export type WorkflowDefinition = z.infer<typeof workflowDefinitionSchema>

/** Run and stage lifecycle states, including durable HITL suspension. */
export const workflowRunStatusSchema = z.enum(['pending', 'running', 'awaiting-hitl', 'succeeded', 'failed', 'blocked', 'cancelled'])

/** Replayable dialogue projection across stages and child sessions. */
export const modelingDialogueTurnSchema = z.strictObject({
  seq: z.int().nonnegative(),
  stagePath: z.string().min(1),
  fromRole: z.string().min(1),
  toRole: z.string().min(1),
  speechAct: z.enum(['delegate', 'deliver', 'challenge', 'revise']),
  summary: z.string(),
  childSessionId: z.string().min(1).optional(),
  artifactPaths: z.array(relativePathSchema).readonly(),
  timestamp: z.number().nonnegative(),
}).readonly()

/** One persisted gate decision and diagnostics. */
export const gateResultSchema = z.strictObject({
  stagePath: z.string().min(1),
  rule: gateEvaluationRuleSchema,
  passed: z.boolean(),
  details: jsonObjectSchema,
}).readonly()

/** Serializable request for the Root Session composer. */
export const pendingHitlSchema = z.strictObject({
  gateId: identifierSchema,
  stagePath: z.string().min(1),
  createdAt: timestampSchema,
  kind: hitlScopeSchema.options[0].unwrap().shape.kind.or(hitlScopeSchema.options[1].unwrap().shape.kind),
  scopeDetail: hitlScopeSchema,
}).refine(request => request.kind === request.scopeDetail.kind, 'HITL scope must match its kind').readonly()

/** Durable cursor and replay state for one workflow invocation. */
export const workflowRunCheckpointSchema = z.strictObject({
  recordSchemaVersion: recordSchemaVersionSchema,
  runId: runIdSchema,
  sessionId: z.string().min(1),
  parentToolCallId: z.string().min(1),
  projectId: projectIdSchema,
  workflowId: workflowIdSchema,
  workflowVersion: z.string().min(1),
  status: workflowRunStatusSchema,
  rootArgs: jsonObjectSchema,
  stages: z.record(z.string().min(1), z.strictObject({
    status: workflowRunStatusSchema,
    attempts: z.int().nonnegative(),
    batchItems: z.record(z.string().min(1), z.strictObject({
      status: workflowRunStatusSchema,
      attempts: z.int().nonnegative(),
    }).readonly()).readonly().optional(),
    details: jsonObjectSchema.optional(),
  }).readonly()).readonly(),
  dialogueTurns: z.array(modelingDialogueTurnSchema).readonly(),
  gateResults: z.array(gateResultSchema).readonly(),
  pendingHitl: pendingHitlSchema.optional(),
  deliverables: z.array(relativePathSchema).readonly(),
  updatedAt: timestampSchema,
}).refine(run => (run.status === 'awaiting-hitl') === (run.pendingHitl !== undefined),
  'A suspended run must carry exactly one pending HITL request').readonly()
/** Checkpoint used to resume execution and replay dialogue cards. */
export type WorkflowRunCheckpoint = z.infer<typeof workflowRunCheckpointSchema>
