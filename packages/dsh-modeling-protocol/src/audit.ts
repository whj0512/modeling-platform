/** Durable audit records and in-memory authorization payload contracts. */
import { z } from 'zod'

import { jsonObjectSchema, recordSchemaVersionSchema, timestampSchema } from './common.ts'
import { auditIdSchema, projectIdSchema, runIdSchema } from './identities.ts'
import { graphdbConfigSchema } from './projects.ts'

/** Closed list of operations an explicit GraphDB grant can cover. */
export const graphdbOperationSchema = z.enum(['append-abox', 'clear-repo', 'overwrite-schema', 'run-inference'])
/** A GraphDB operation requiring explicit authorization. */
export type GraphdbOperation = z.infer<typeof graphdbOperationSchema>

/** Structured GraphDB scope shown to a Root Session before authorization. */
export const graphdbAuthorizationScopeSchema = graphdbConfigSchema.unwrap().extend({
  allowedOps: z.array(graphdbOperationSchema).min(1).readonly(),
  forbiddenOps: z.array(graphdbOperationSchema).readonly(),
}).refine(scope => scope.allowedOps.every(operation => !scope.forbiddenOps.includes(operation)),
  'Allowed and forbidden operations must be disjoint').readonly()

/** Scope and lifetime data carried by an in-memory one-time token. */
export const authorizationScopeTokenPayloadSchema = z.strictObject({
  runId: runIdSchema,
  repoUrl: graphdbConfigSchema.unwrap().shape.repoUrl,
  repoId: graphdbConfigSchema.unwrap().shape.repoId,
  operationScope: graphdbOperationSchema,
  expiresAt: timestampSchema,
}).readonly()
/** Validated payload for an in-memory token. */
export type AuthorizationScopeTokenPayload = z.infer<typeof authorizationScopeTokenPayloadSchema>

/** Durable account of a gate, grant, rollback or baseline switch. */
export const auditRecordSchema = z.strictObject({
  recordSchemaVersion: recordSchemaVersionSchema,
  auditId: auditIdSchema,
  timestamp: timestampSchema,
  projectId: projectIdSchema,
  sessionId: z.string().min(1),
  runId: runIdSchema.optional(),
  category: z.enum(['gate', 'hitl-confirm', 'graphdb-auth', 'rollback', 'baseline-switch']),
  actor: z.string().min(1),
  targetResource: z.string().min(1),
  scopeSummary: z.string(),
  decision: z.enum(['approved', 'rejected', 'passed', 'blocked', 'completed', 'failed']),
  details: jsonObjectSchema,
}).readonly()
/** Persisted account of a significant modeling decision. */
export type AuditRecord = z.infer<typeof auditRecordSchema>
