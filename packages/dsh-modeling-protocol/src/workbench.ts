/** Workspace workbench and native pipeline artifact contracts. */
import { z } from 'zod'
import { dslDimensionSchema } from './dsl-graph.ts'
import { projectIdSchema } from './identities.ts'
import { graphdbConfigSchema, graphdbSyncStatusSchema, relativePathSchema, snapshotDiffResultSchema } from './projects.ts'

const strings = z.array(z.string()).readonly()
const sourceRange = z.object({ start_line: z.int().positive(), end_line: z.int().positive() })
const requirement = z.object({
  requirement_id: z.string().min(1), source_location: sourceRange.extend({ section: z.string() }).readonly(),
  source_text: z.string(), requirement_type: z.string(), responsibility_scope: z.string(),
  preconditions: strings, trigger: z.string(), expected_results: strings,
  evidence: z.array(sourceRange.extend({ expected_result: z.string(), source_quote: z.string() }).readonly()).readonly(),
  dependency_contract: z.object({
    provider: z.string(), provided_inputs: strings, referenced_document: z.string(),
  }).readonly().nullish(),
  testability: z.string(), inferred: z.boolean(), reason: z.string(),
}).readonly()

/** Read view of requirements.json as produced by the native Skill. */
export const featureRequirementsSchema = z.object({
  feature_id: z.string().optional(), source: z.object({ path: z.string() }).readonly().optional(),
  requirements: z.array(requirement).readonly(),
}).readonly()

const coverage = z.object({
  status: z.enum(['covered', 'partial', 'missing', 'not-applicable', 'external-dependency', 'non-testable', 'deferred']),
  assertions: strings, uncovered_assertions: strings, reason: z.string(),
})
const diskCoverageStatus = z.enum(['covered', 'partial', 'missing', 'not_applicable', 'external_dependency', 'non_testable', 'deferred'])

/** Read view of requirement_dsl_map.json including external Skill wire spellings. */
export const featureDslMapSchema = z.object({
  coverage: z.array(coverage.extend({
    status: diskCoverageStatus, requirement_id: z.string().min(1), artifacts: strings,
  }).readonly()).readonly(),
}).readonly()

const dslFile = z.object({
  relPath: relativePathSchema, dimension: dslDimensionSchema, exists: z.boolean(),
}).readonly()
const linkedDsl = dslFile.unwrap().extend({ anchor: z.string().optional() }).readonly()

/** One feature's source and linked modeling artifacts. */
export const workbenchFeatureSchema = z.object({
  featureDir: relativePathSchema.nullable(), name: z.string(), featureId: z.string().optional(),
  source: z.object({ path: relativePathSchema }).readonly().optional(),
  dslFiles: z.array(dslFile).readonly(),
  requirements: z.array(requirement.unwrap().extend({
    coverage: coverage.extend({ artifacts: z.array(linkedDsl).readonly() }).readonly().nullable(),
  }).readonly()).readonly(),
}).readonly()
/** One function directory projected into the workbench. */
export type WorkbenchFeature = z.infer<typeof workbenchFeatureSchema>

/** GraphDB sync status and feature jump targets for the workbench relationship view. */
export const projectGraphSnapshotSchema = z.object({
  projectId: projectIdSchema, syncStatus: graphdbSyncStatusSchema, graphdbConfig: graphdbConfigSchema,
  features: z.array(workbenchFeatureSchema.unwrap().pick({ featureDir: true, name: true, source: true }).readonly()).readonly(),
}).readonly()

/** Complete workspace view after filesystem and coverage discovery. */
export const workspaceWorkbenchSnapshotSchema = z.object({
  projectId: projectIdSchema, features: z.array(workbenchFeatureSchema).readonly(), graphdbSyncStatus: graphdbSyncStatusSchema,
  warnings: strings,
  summary: z.object({
    featureCount: z.int(), requirementCount: z.int(), testableCount: z.int(), coveredCount: z.int(), partialCount: z.int(),
    missingCount: z.int(), dslFileCount: z.int(),
  }).readonly(),
}).readonly()
/** Workspace-wide requirements and DSL model index. */
export type WorkspaceWorkbenchSnapshot = z.infer<typeof workspaceWorkbenchSnapshotSchema>

/** Shared selection for resource and unary artifact comparisons. */
export const artifactDiffSelectionSchema = z.object({
  projectId: projectIdSchema, left: relativePathSchema, right: relativePathSchema, mode: z.enum(['chunks', 'text']),
  relPath: relativePathSchema.optional(),
}).readonly()

const chunkChange = z.object({
  kind: z.enum(['added', 'removed', 'modified', 'renamed']), before: relativePathSchema.optional(), after: relativePathSchema.optional(),
}).readonly()

/** Unified text comparisons and chunk changes from versions or active artifacts. */
export const artifactDiffSnapshotSchema = z.object({
  projectId: projectIdSchema, mode: z.enum(['text', 'chunks']), left: relativePathSchema, right: relativePathSchema,
  comparison: snapshotDiffResultSchema, documents: z.array(z.object({
    relPath: relativePathSchema, unified: z.string(), alignmentChangesPath: relativePathSchema.optional(),
  }).readonly()).readonly(),
  chunks: z.array(chunkChange).readonly(),
}).readonly()
