/** Project workspace, baseline, snapshot and GraphDB synchronization contracts. */
import { z } from 'zod'

import { recordSchemaVersionSchema, timestampSchema } from './common.ts'
import { baselineIdSchema, projectIdSchema, runIdSchema, snapshotIdSchema, workflowIdSchema } from './identities.ts'

/** A nonempty project-relative path with portable path separators. */
export const relativePathSchema = z.string().min(1).refine(path =>
  !/[\\:\x00-\x1f]/.test(path) && path.split('/').every(part => part !== '' && part !== '.' && part !== '..'),
'Expected a portable relative path',
)

/** Lowercase content address used by the project object pool. */
export const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/)
/** Named cause of a project version snapshot. */
export const snapshotTriggerSchema = z.enum(['baseline-locked', 'pre-align', 'post-align', 'feature-completed', 'ttl-generated', 'manual-rollback'])

/** Discriminator for project-wide and single-feature snapshots. */
export const snapshotScopeSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('project') }).readonly(),
  z.strictObject({ kind: z.literal('feature'), featureDir: relativePathSchema }).readonly(),
])
/** The selected scope of a snapshot operation. */
export type SnapshotScope = z.infer<typeof snapshotScopeSchema>

/** Archived original input paths indexed by baseline. */
export const projectBaselineSchema = z.strictObject({
  recordSchemaVersion: recordSchemaVersionSchema,
  baselineId: baselineIdSchema,
  paths: z.array(relativePathSchema).readonly(),
  createdAt: timestampSchema,
  lockedAt: timestampSchema.optional(),
}).readonly()

/** GraphDB destination configuration without credentials. */
export const graphdbConfigSchema = z.strictObject({
  repoUrl: z.url({ protocol: /^https?$/ }),
  repoId: z.string().min(1),
}).readonly()

/** Fingerprint of the last authorized GraphDB synchronization. */
export const graphdbSyncRecordSchema = z.strictObject({
  recordSchemaVersion: recordSchemaVersionSchema,
  snapshotId: snapshotIdSchema,
  ttlSha256: sha256Schema,
  repoUrl: graphdbConfigSchema.unwrap().shape.repoUrl,
  repoId: graphdbConfigSchema.unwrap().shape.repoId,
  syncedAt: timestampSchema,
}).readonly()
/** Persisted GraphDB synchronization fingerprint. */
export type GraphdbSyncRecord = z.infer<typeof graphdbSyncRecordSchema>

/** Workspace record owned by the projects domain. */
export const modelingProjectRecordSchema = z.strictObject({
  recordSchemaVersion: recordSchemaVersionSchema,
  projectId: projectIdSchema,
  workspaceRoot: z.string().min(1),
  activeBaselineId: baselineIdSchema.nullable(),
  baselines: z.array(projectBaselineSchema).readonly(),
  readonlyBaselinePaths: z.array(relativePathSchema).readonly(),
  latestSnapshotId: snapshotIdSchema.optional(),
  graphdbConfig: graphdbConfigSchema.optional(),
  graphdbSyncRecord: graphdbSyncRecordSchema.optional(),
}).readonly()
/** Persisted project workspace state. */
export type ModelingProjectRecord = z.infer<typeof modelingProjectRecordSchema>

/** Disk manifest for a content-addressed project snapshot. */
export const projectSnapshotManifestSchema = z.strictObject({
  recordSchemaVersion: recordSchemaVersionSchema,
  snapshotId: snapshotIdSchema,
  projectId: projectIdSchema,
  baselineId: baselineIdSchema,
  parentSnapshotId: snapshotIdSchema.optional(),
  createdAt: timestampSchema,
  trigger: snapshotTriggerSchema,
  scope: snapshotScopeSchema,
  provenance: z.strictObject({
    runId: runIdSchema, workflowId: workflowIdSchema, workflowVersion: z.string().min(1), sessionId: z.string().min(1),
  }).readonly().optional(),
  files: z.record(relativePathSchema, z.strictObject({ sha256: sha256Schema, size: z.int().nonnegative() }).readonly()).readonly(),
}).readonly()
/** Versioned manifest stored in the project snapshot directory. */
export type ProjectSnapshotManifest = z.infer<typeof projectSnapshotManifestSchema>
