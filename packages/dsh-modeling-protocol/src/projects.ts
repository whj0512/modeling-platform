/** Project workspace, baseline, snapshot and GraphDB synchronization contracts. */
import { z } from 'zod'

import { recordSchemaVersionSchema, timestampSchema } from './common.ts'
import { auditIdSchema, baselineIdSchema, projectIdSchema, runIdSchema, snapshotIdSchema, workflowIdSchema } from './identities.ts'

/** A nonempty project-relative path with portable path separators. */
export const relativePathSchema = z.string().min(1).refine(path =>
  !/[\\:\x00-\x1f]/.test(path) && path.split('/').every(part => part !== '' && !/[. ]$/.test(part) && !/[<>|?*"]/u.test(part)
    && !/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part)),
'Expected a portable relative path',
)

/** Lowercase content address used by the project object pool. */
export const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/)
/** Named cause of a project version snapshot. */
export const snapshotTriggerSchema = z.enum(['baseline-locked', 'pre-align', 'post-align', 'feature-completed', 'ttl-generated', 'manual', 'manual-rollback'])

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
  ttlPath: relativePathSchema.optional(),
  repoUrl: graphdbConfigSchema.unwrap().shape.repoUrl,
  repoId: graphdbConfigSchema.unwrap().shape.repoId,
  syncedAt: timestampSchema,
  auditId: auditIdSchema.optional(),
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
  maxConcurrency: z.int().positive().optional(),
  domainPackId: z.string().min(1).optional(),
}).readonly()
/** Persisted project workspace state. */
export type ModelingProjectRecord = z.infer<typeof modelingProjectRecordSchema>

/** A validated index of relative paths to content in the object pool. */
export const projectFileIndexSchema = z.record(relativePathSchema, z.strictObject({
  sha256: sha256Schema, size: z.int().nonnegative(),
}).readonly()).readonly()
/** File index persisted by the version store. */
export type ProjectFileIndex = z.infer<typeof projectFileIndexSchema>

/** Disk manifest tracking archived copies and their object references. */
export const baselineArchiveManifestSchema = z.strictObject({
  recordSchemaVersion: recordSchemaVersionSchema,
  baselineId: baselineIdSchema,
  files: projectFileIndexSchema,
  sourceFiles: projectFileIndexSchema,
}).readonly()
/** File references owned by a baseline archive. */
export type BaselineArchiveManifest = z.infer<typeof baselineArchiveManifestSchema>

/** Value returned after a baseline is uploaded or locked. */
export type ProjectBaseline = z.infer<typeof projectBaselineSchema>

/** Disk manifest for a content-addressed project snapshot. */
export const projectSnapshotManifestSchema = z.strictObject({
  recordSchemaVersion: recordSchemaVersionSchema,
  snapshotId: snapshotIdSchema,
  projectId: projectIdSchema,
  baselineId: baselineIdSchema.nullable(),
  parentSnapshotId: snapshotIdSchema.optional(),
  createdAt: timestampSchema,
  trigger: snapshotTriggerSchema,
  scope: snapshotScopeSchema,
  provenance: z.strictObject({
    runId: runIdSchema, workflowId: workflowIdSchema, workflowVersion: z.string().min(1), sessionId: z.string().min(1),
  }).readonly().optional(),
  files: projectFileIndexSchema,
}).readonly()
/** Versioned manifest stored in the project snapshot directory. */
export type ProjectSnapshotManifest = z.infer<typeof projectSnapshotManifestSchema>

/** Snapshot comparison and optional unified text diff for an individual path. */
export const snapshotDiffResultSchema = z.strictObject({
  added: z.array(relativePathSchema).readonly(),
  removed: z.array(relativePathSchema).readonly(),
  modified: z.array(relativePathSchema).readonly(),
  document: z.strictObject({ path: relativePathSchema, unified: z.string().nullable() }).readonly().optional(),
}).readonly()
/** Differences between immutable snapshot manifests. */
export type SnapshotDiffResult = z.infer<typeof snapshotDiffResultSchema>

/** Destination and local content comparison for the last GraphDB upload. */
export const graphdbSyncStatusSchema = z.strictObject({
  status: z.enum(['synced', 'stale', 'never-synced']),
  syncRecord: graphdbSyncRecordSchema.optional(),
  driftReasons: z.array(z.enum(['local-model', 'destination'])).readonly().optional(),
}).readonly()
/** Current synchronization state. */
export type GraphdbSyncStatus = z.infer<typeof graphdbSyncStatusSchema>

/** Filename for an incoming raw baseline upload, without any directory components. */
export const baselineUploadNameSchema = relativePathSchema.refine(path =>
  !path.includes('/') && /\.(?:docx|pdf|md)$/i.test(path), 'Expected a DOCX, PDF or Markdown filename')

/** Query metadata paired with the streaming binary request body. */
export const baselineUploadQuerySchema = z.strictObject({
  projectId: projectIdSchema,
  baselineId: baselineIdSchema,
  filename: baselineUploadNameSchema,
}).readonly()
/** Validated streaming upload metadata. */
export type BaselineUploadQuery = z.infer<typeof baselineUploadQuerySchema>
