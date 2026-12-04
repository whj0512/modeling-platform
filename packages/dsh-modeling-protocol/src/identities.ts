/** Branded identities shared by otherwise independent domain contracts. */
import type { z } from 'zod'
import { identifierSchema } from './common.ts'

/** Run identity validator. */
export const runIdSchema = identifierSchema.brand<'RunId'>()
/** Workflow identity validator. */
export const workflowIdSchema = identifierSchema.brand<'WorkflowId'>()
/** Project identity validator. */
export const projectIdSchema = identifierSchema.brand<'ProjectId'>()
/** Snapshot identity validator. */
export const snapshotIdSchema = identifierSchema.brand<'SnapshotId'>()
/** Audit identity validator. */
export const auditIdSchema = identifierSchema.brand<'AuditId'>()
/** Baseline identity validator. */
export const baselineIdSchema = identifierSchema.brand<'BaselineId'>()

/** Validated run identity. */
export type RunId = z.infer<typeof runIdSchema>
/** Validated workflow identity. */
export type WorkflowId = z.infer<typeof workflowIdSchema>
/** Validated project identity. */
export type ProjectId = z.infer<typeof projectIdSchema>
/** Validated snapshot identity. */
export type SnapshotId = z.infer<typeof snapshotIdSchema>
/** Validated audit identity. */
export type AuditId = z.infer<typeof auditIdSchema>
/** Validated baseline identity. */
export type BaselineId = z.infer<typeof baselineIdSchema>
