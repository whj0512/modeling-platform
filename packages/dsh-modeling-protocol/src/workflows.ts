/** Versioned workflow graph, gate and resumable execution checkpoint contracts. */
import { z } from 'zod'

import { graphdbAuthorizationScopeSchema } from './audit.ts'
import { identifierSchema, jsonObjectSchema, modelingErrorCodeSchema, recordSchemaVersionSchema, timestampSchema } from './common.ts'
import { projectIdSchema, runIdSchema, workflowIdSchema } from './identities.ts'
import { relativePathSchema, snapshotTriggerSchema } from './projects.ts'
import { ioContractSchema, skillNameSchema } from './skills.ts'
import { promptTemplateSpecSchema } from './templates.ts'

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
  z.strictObject({ kind: z.literal('follow-latest'), workflowId: workflowIdSchema, expectedContract: ioContractSchema.optional() }).readonly(),
])
/** Immutable or floating workflow dependency. */
export type WorkflowReference = z.infer<typeof workflowReferenceSchema>

/** The explicit scope of a confirmation or GraphDB authorization. */
export const hitlScopeSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('confirm'), summary: z.string().min(1), artifactPath: relativePathSchema.optional(),
  }).readonly(),
  z.strictObject({ kind: z.literal('graphdb-auth'), scope: graphdbAuthorizationScopeSchema }).readonly(),
])
/** Scope presented to the Root Session and confirmed verbatim. */
export type HitlScope = z.infer<typeof hitlScopeSchema>

const node = { nodeId: identifierSchema, label: z.string().min(1) }

/** Executable stages and control nodes supported by modeling workflows. */
export const workflowNodeSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    ...node, kind: z.literal('skill'), skillName: skillNameSchema, args: jsonObjectSchema.optional(),
    snapshotBefore: snapshotTriggerSchema.optional(), snapshotAfter: snapshotTriggerSchema.optional(),
    lockItemization: z.boolean().optional(),
  }).readonly(),
  z.strictObject({ ...node, kind: z.literal('subworkflow'), reference: workflowReferenceSchema }).readonly(),
  z.strictObject({
    ...node, kind: z.literal('foreach'), itemsBinding: z.string().min(1), bodyNodeId: identifierSchema,
    concurrency: z.int().positive().optional(), mergeRelationDeltas: z.boolean().optional(),
  }).readonly(),
  z.strictObject({ ...node, kind: z.literal('gate'), rule: gateEvaluationRuleSchema }).readonly(),
  z.strictObject({ ...node, kind: z.literal('merge'), batchNodeId: identifierSchema }).readonly(),
  z.strictObject({
    ...node, kind: z.literal('loop'), bodyNodeId: identifierSchema, until: gateEvaluationRuleSchema, maxRetries: z.int().nonnegative().optional(),
  }).readonly(),
  z.strictObject({
    ...node, kind: z.literal('hitl'), request: hitlScopeSchema, useProjectGraphdb: z.boolean().optional(),
    lockItemization: z.boolean().optional(),
  }).readonly(),
])
/** A workflow stage or control node. */
export type WorkflowNode = z.infer<typeof workflowNodeSchema>

/** A directed edge between nodes in one workflow definition. */
export const workflowEdgeSchema = z.strictObject({
  fromNodeId: identifierSchema,
  toNodeId: identifierSchema,
  condition: z.enum(['passed', 'blocked', 'pass', 'loop', 'block', 'approve', 'reject']).optional(),
  bindings: z.record(z.string().min(1), z.string().min(1)).readonly().optional(),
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
  latestDraftVersion: z.string().min(1).optional(),
  studioReleases: z.array(z.string().min(1)).readonly().optional(),
  deleted: z.literal(true).optional(),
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
  releaseNotes: z.string().optional(),
  positions: z.record(identifierSchema, z.strictObject({ x: z.number(), y: z.number() }).readonly()).readonly().optional(),
}).readonly()
/** Persisted workflow graph of a particular version. */
export type WorkflowDefinition = z.infer<typeof workflowDefinitionSchema>

/** SemVer for newly published studio releases, normalized to the stored form. */
export const workflowSemverSchema = z.string().trim().regex(
  /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/,
).refine(value => !(value.split('+')[0]?.match(/^[^-]+-(.+)$/)?.[1]?.split('.') ?? []).some(part => /^0\d+$/.test(part)))
  .transform(value => value.replace(/^v/, ''))

/** User-editable copy for the template generated from the graph contract. */
export const workflowTemplateOptionsSchema = promptTemplateSpecSchema.options[0].unwrap().pick({
  slashName: true, label: true, aliases: true, immutableGuardrails: true,
}).extend({
  slotCopy: z.record(identifierSchema, z.strictObject({
    label: z.string().min(1), placeholder: z.string().optional(),
  }).readonly()).readonly().optional(),
}).readonly()
/** Copy supplied by the workflow publication wizard. */
export type WorkflowTemplateOptions = z.infer<typeof workflowTemplateOptionsSchema>

/** Publishes a studio draft as a new immutable release. */
export const workflowReleaseRequestSchema = z.strictObject({
  definition: workflowDefinitionSchema, version: workflowSemverSchema, releaseNotes: z.string(),
  template: workflowTemplateOptionsSchema,
}).readonly()
/** Complete payload for a studio publication. */
export type WorkflowReleaseRequest = z.infer<typeof workflowReleaseRequestSchema>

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
/** Durable pending human decision. */
export type PendingHitl = z.infer<typeof pendingHitlSchema>

/** Stage and batch outcomes that the dispatcher can replay. */
export const workflowStageSchema = z.strictObject({
  status: workflowRunStatusSchema,
  attempts: z.int().nonnegative(),
  batchItems: z.record(z.string().min(1), z.strictObject({
    status: workflowRunStatusSchema, attempts: z.int().nonnegative(), details: jsonObjectSchema.optional(),
  }).readonly()).readonly().optional(),
  details: jsonObjectSchema.optional(),
}).readonly()
/** Persisted progress of a stage. */
export type WorkflowStage = z.infer<typeof workflowStageSchema>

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
  stages: z.record(z.string().min(1), workflowStageSchema).readonly(),
  resolvedVersions: z.record(z.string().min(1), z.string().min(1)).readonly().optional(),
  workflowName: z.string().min(1).optional(),
  dialogueTurns: z.array(modelingDialogueTurnSchema).readonly(),
  gateResults: z.array(gateResultSchema).readonly(),
  pendingHitl: pendingHitlSchema.optional(),
  deliverables: z.array(relativePathSchema).readonly(),
  updatedAt: timestampSchema,
}).refine(run => (run.status === 'awaiting-hitl') === (run.pendingHitl !== undefined),
  'A suspended run must carry exactly one pending HITL request').readonly()
/** Checkpoint used to resume execution and replay dialogue cards. */
export type WorkflowRunCheckpoint = z.infer<typeof workflowRunCheckpointSchema>

/** Inputs accepted from the standard workflow tool. */
export const runWorkflowToolInputSchema = z.strictObject({
  workflowId: workflowIdSchema, workspaceRoot: z.string().min(1), version: z.string().min(1).optional(),
  input: jsonObjectSchema.optional(),
}).readonly()
/** Validated workflow invocation. */
export type RunWorkflowToolInput = z.infer<typeof runWorkflowToolInputSchema>

/** Frozen Tool result available even after removing the live run record. */
export const workflowRunSummarySchema = z.strictObject({
  runId: runIdSchema, workflowName: z.string().min(1), workflowVersion: z.string().min(1), outcome: workflowRunStatusSchema,
  stageSummary: z.array(z.strictObject({ stagePath: z.string(), status: workflowRunStatusSchema }).readonly()).readonly(),
  gateSummary: z.array(z.strictObject({ stagePath: z.string(), passed: z.boolean() }).readonly()).readonly(),
  deliverables: z.array(relativePathSchema).readonly(),
  batchStats: z.strictObject({
    total: z.int().nonnegative(), succeeded: z.int().nonnegative(), failed: z.int().nonnegative(),
  }).readonly().optional(),
}).readonly()
/** Compact Tool result projection. */
export type WorkflowRunSummary = z.infer<typeof workflowRunSummarySchema>

/** Refers to a pending decision through its owning run. */
export const sessionPendingHitlSchema = z.strictObject({
  runId: runIdSchema, request: pendingHitlSchema,
}).readonly()
/** A pending Root Session composer entry. */
export type SessionPendingHitl = z.infer<typeof sessionPendingHitlSchema>

/** Dry-run diagnosis with an actionable location and error code. */
export const workflowDiagnosticSchema = z.strictObject({
  severity: z.enum(['error', 'warning']), code: modelingErrorCodeSchema, message: z.string(),
  path: z.array(z.string()).readonly(),
  nodePath: z.array(z.string()).readonly().optional(),
}).readonly()
/** A static validation diagnosis. */
export type WorkflowDiagnostic = z.infer<typeof workflowDiagnosticSchema>
