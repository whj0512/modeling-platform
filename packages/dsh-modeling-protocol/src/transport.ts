/** Endpoint-owned request, result and stream frame contracts. */
import { z } from 'zod'

import { auditRecordSchema } from './audit.ts'
import { identifierSchema, jsonObjectSchema, resultSchema } from './common.ts'
import { domainPackSelectionSchema } from './domain-packs.ts'
import { dslSaveFileRequestSchema, dslSaveFileResponseSchema, dslToGraphRequestSchema, dslToGraphResponseSchema } from './dsl-graph.ts'
import { baselineIdSchema, projectIdSchema, runIdSchema, snapshotIdSchema, workflowIdSchema } from './identities.ts'
import { sha256Schema, graphdbConfigSchema, graphdbSyncStatusSchema, modelingProjectRecordSchema, projectBaselineSchema, projectSnapshotManifestSchema, relativePathSchema, snapshotDiffResultSchema, snapshotScopeSchema, snapshotTriggerSchema } from './projects.ts'
import {
  g6GraphResponseSchema, graphdbCreateRepositoryRequestSchema, graphdbCreateRepositoryResponseSchema,
  graphdbG6QuerySchema, graphdbListRepositoriesRequestSchema, graphdbListRepositoriesResponseSchema,
} from './ontology-graph.ts'
import { modelingResourcePayloadSchema } from './resources.ts'
import { skillDetailSchema, skillRelationGraphSchema } from './skill-views.ts'
import {
  skillDeleteTargetSchema, skillFolderNameSchema, skillFolderRecordSchema, skillImportPreviewSchema, skillMetaRecordSchema,
  skillNameSchema, skillRelationSchema, skillTreeSnapshotSchema,
} from './skills.ts'
import { promptTemplateSpecSchema, templateAutoContextSchema, templateCompileDraftSchema, templateFileSchema, templateWorkspaceRequestSchema } from './templates.ts'
import { artifactDiffSelectionSchema, artifactDiffSnapshotSchema, projectGraphSnapshotSchema, workspaceWorkbenchSnapshotSchema } from './workbench.ts'
import { hitlScopeSchema, sessionPendingHitlSchema, workflowDefinitionSchema, workflowDiagnosticSchema, workflowRecordSchema, workflowReleaseRequestSchema, workflowRunCheckpointSchema, workflowStatusSchema } from './workflows.ts'

function endpoint<Request extends z.ZodType, Response extends z.ZodType>(request: Request, response: Response) {
  return { request, response: resultSchema(response) } as const
}

const empty = z.strictObject({}).readonly()
const done = z.null()
const project = z.strictObject({ projectId: projectIdSchema }).readonly()
const folder = z.strictObject({ folderId: identifierSchema }).readonly()
const skill = z.strictObject({ skillName: skillNameSchema }).readonly()
const workflow = z.strictObject({ workflowId: workflowIdSchema }).readonly()
const run = z.strictObject({ runId: runIdSchema }).readonly()
const workspace = z.strictObject({ workspaceRoot: z.string().min(1) }).readonly()
const prompt = z.strictObject({ prompt: z.string(), warnings: z.array(z.string()).readonly() }).readonly()
const diff = z.strictObject({
  projectId: projectIdSchema, leftId: snapshotIdSchema, rightId: snapshotIdSchema, relPath: relativePathSchema.optional(),
  relPathPrefix: relativePathSchema.optional(),
}).readonly()

/** Unary endpoints owned by modeling. */
export const MODELING_RPC_ENDPOINTS = {
  'modeling.ping': endpoint(empty, z.strictObject({ message: z.literal('pong') }).readonly()),
  'modeling.skills.getTreeSnapshot': endpoint(empty, skillTreeSnapshotSchema),
  'modeling.skills.createFolder': endpoint(z.strictObject({
    parentId: identifierSchema.nullable(), name: skillFolderNameSchema, description: z.string().optional(),
  }).readonly(), skillFolderRecordSchema),
  'modeling.skills.renameFolder': endpoint(folder.unwrap().extend({ name: skillFolderNameSchema }).readonly(), skillFolderRecordSchema),
  'modeling.skills.deleteFolder': endpoint(folder, done),
  'modeling.skills.moveSkill': endpoint(skill.unwrap().extend(folder.unwrap().shape).readonly(), skillMetaRecordSchema),
  'modeling.skills.getDetail': endpoint(skill, skillDetailSchema),
  'modeling.skills.readPackageFile': endpoint(skill.unwrap().extend({ path: relativePathSchema }).readonly(), z.strictObject({ content: z.string() }).readonly()),
  'modeling.skills.getRelationGraph': endpoint(empty, skillRelationGraphSchema),
  'modeling.skills.setCustomRelations': endpoint(skill.unwrap().extend({ customRelations: z.array(skillRelationSchema).readonly() }).readonly(), skillMetaRecordSchema),
  'modeling.skills.inspectDeleteImpact': endpoint(skillDeleteTargetSchema, z.array(workflowRecordSchema).readonly()),
  'modeling.skills.archiveSkill': endpoint(skill, skillMetaRecordSchema),
  'modeling.skills.restoreSkill': endpoint(skill, skillMetaRecordSchema),
  'modeling.skills.deleteSkill': endpoint(skill, done),
  'modeling.skills.commitImport': endpoint(z.strictObject({
    importId: identifierSchema, overwrite: z.boolean(),
  }).readonly(), skillMetaRecordSchema),
  'modeling.skills.cancelImport': endpoint(z.strictObject({ importId: identifierSchema }).readonly(), done),
  'modeling.templates.list': endpoint(empty, z.array(promptTemplateSpecSchema).readonly()),
  'modeling.templates.resolveAutoContext': endpoint(templateWorkspaceRequestSchema, templateAutoContextSchema),
  'modeling.templates.compilePreview': endpoint(templateCompileDraftSchema, prompt),
  'modeling.templates.compileAndPreparePrompt': endpoint(z.strictObject({
    sessionId: z.string().min(1), draft: templateCompileDraftSchema,
  }).readonly(), prompt),
  'modeling.workflows.list': endpoint(z.strictObject({ status: workflowStatusSchema.optional() }).readonly(), z.array(workflowRecordSchema).readonly()),
  'modeling.workflows.getVersion': endpoint(workflow.unwrap().extend({ version: z.string().min(1) }).readonly(), workflowDefinitionSchema),
  'modeling.workflows.listVersions': endpoint(workflow, z.array(workflowDefinitionSchema).readonly()),
  'modeling.workflows.getReferences': endpoint(workflow, z.array(workflowRecordSchema).readonly()),
  'modeling.workflows.listEvaluators': endpoint(empty, z.array(identifierSchema).readonly()),
  'modeling.workflows.saveDraft': endpoint(workflowDefinitionSchema, workflowDefinitionSchema),
  'modeling.workflows.dryRun': endpoint(workflowDefinitionSchema, z.strictObject({ issues: z.array(workflowDiagnosticSchema).readonly() }).readonly()),
  'modeling.workflows.publish': endpoint(workflow.unwrap().extend({ version: z.string().min(1) }).readonly(), workflowDefinitionSchema),
  'modeling.workflows.previewTemplate': endpoint(workflowDefinitionSchema, promptTemplateSpecSchema),
  'modeling.workflows.publishRelease': endpoint(workflowReleaseRequestSchema, workflowDefinitionSchema),
  'modeling.workflows.archive': endpoint(workflow, workflowRecordSchema),
  'modeling.workflows.delete': endpoint(workflow, done),
  'modeling.workflows.getRunDetail': endpoint(run, workflowRunCheckpointSchema),
  'modeling.workflows.findRun': endpoint(z.strictObject({
    sessionId: z.string().min(1), parentToolCallId: z.string().min(1),
  }).readonly(), workflowRunCheckpointSchema.nullable()),
  'modeling.workflows.resolveHitl': endpoint(run.unwrap().extend({
    gateId: identifierSchema, decision: z.enum(['approved', 'rejected']), confirmedScope: hitlScopeSchema.optional(), note: z.string().optional(),
  }).readonly(), workflowRunCheckpointSchema),
  'modeling.workflows.retryBatchItem': endpoint(run.unwrap().extend({
    stagePath: z.string().min(1), itemKey: z.string().min(1),
  }).readonly(), workflowRunCheckpointSchema),
  'modeling.workflows.cancelRun': endpoint(run, workflowRunCheckpointSchema),
  'modeling.projects.resolveByWorkspace': endpoint(workspace, modelingProjectRecordSchema),
  'modeling.projects.getSettings': endpoint(project, z.strictObject({
    graphdbConfig: graphdbConfigSchema, maxConcurrency: z.int().positive(),
  }).readonly()),
  'modeling.projects.updateConcurrency': endpoint(project.unwrap().extend({ maxConcurrency: z.int().positive() }).readonly(), modelingProjectRecordSchema),
  'modeling.projects.updateGraphdbConfig': endpoint(project.unwrap().extend({ graphdbConfig: graphdbConfigSchema }).readonly(), modelingProjectRecordSchema),
  'modeling.projects.registerReadonlyBaseline': endpoint(project.unwrap().extend({
    baselineId: baselineIdSchema, paths: z.array(relativePathSchema).min(1).readonly(),
    sourcePaths: z.array(relativePathSchema).readonly().optional(),
  }).readonly(), modelingProjectRecordSchema),
  'modeling.projects.listBaselines': endpoint(project, z.array(projectBaselineSchema).readonly()),
  'modeling.projects.switchBaseline': endpoint(project.unwrap().extend({ baselineId: baselineIdSchema, sessionId: z.string().min(1).optional() }).readonly(), modelingProjectRecordSchema),
  'modeling.projects.listSnapshots': endpoint(project.unwrap().extend({ featureDir: relativePathSchema.optional() }).readonly(), z.array(projectSnapshotManifestSchema).readonly()),
  'modeling.projects.createSnapshot': endpoint(project.unwrap().extend({ trigger: snapshotTriggerSchema, scope: snapshotScopeSchema }).readonly(), projectSnapshotManifestSchema),
  'modeling.projects.diffSnapshots': endpoint(diff, snapshotDiffResultSchema),
  'modeling.projects.rollbackSnapshot': endpoint(project.unwrap().extend({ snapshotId: snapshotIdSchema, scope: snapshotScopeSchema, sessionId: z.string().min(1).optional() }).readonly(), projectSnapshotManifestSchema),
  'modeling.projects.getGraphdbSyncStatus': endpoint(project, graphdbSyncStatusSchema),
  'modeling.projects.listAuditRecords': endpoint(project.unwrap().extend({ limit: z.int().positive().optional(), offset: z.int().nonnegative().optional() }).readonly(), z.array(auditRecordSchema).readonly()),
  'modeling.artifacts.getRtmSnapshot': endpoint(project.unwrap().extend({ feature: relativePathSchema.optional() }).readonly(), jsonObjectSchema),
  'modeling.artifacts.getWorkbenchSnapshot': endpoint(project, workspaceWorkbenchSnapshotSchema),
  'modeling.artifacts.getProjectGraphSnapshot': endpoint(project, projectGraphSnapshotSchema),
  'modeling.artifacts.getDiffSnapshot': endpoint(artifactDiffSelectionSchema, artifactDiffSnapshotSchema),
  'modeling.dsl.readFile': endpoint(project.unwrap().extend({ relPath: relativePathSchema }).readonly(),
    z.strictObject({ text: z.string(), sha256: sha256Schema, readOnly: z.boolean() }).readonly()),
  'modeling.dsl.toGraph': endpoint(dslToGraphRequestSchema, dslToGraphResponseSchema),
  'modeling.dsl.saveFile': endpoint(dslSaveFileRequestSchema, dslSaveFileResponseSchema),
  'modeling.graph.queryGraphdb': endpoint(graphdbG6QuerySchema, g6GraphResponseSchema),
  'modeling.graph.listRepositories': endpoint(graphdbListRepositoriesRequestSchema, graphdbListRepositoriesResponseSchema),
  'modeling.graph.createRepository': endpoint(graphdbCreateRepositoryRequestSchema, graphdbCreateRepositoryResponseSchema),
  'modeling.domainPacks.list': endpoint(project, domainPackSelectionSchema),
  'modeling.domainPacks.select': endpoint(project.unwrap().extend({ packId: identifierSchema.nullable() }).readonly(), domainPackSelectionSchema),
} as const satisfies Readonly<Record<'modeling.ping' | `modeling.${string}.${string}`, ReturnType<typeof endpoint>>>

type EndpointRegistry = typeof MODELING_RPC_ENDPOINTS
/** Names reserved for modeling unary RPC. */
export type ModelingRpcEndpoint = keyof EndpointRegistry
/** Validated request for an endpoint. */
export type ModelingRpcRequest<Name extends ModelingRpcEndpoint> = z.infer<EndpointRegistry[Name]['request']>
/** Validated result for an endpoint. */
export type ModelingRpcResult<Name extends ModelingRpcEndpoint> = z.infer<EndpointRegistry[Name]['response']>

/** Monotonic heartbeat snapshot emitted on connect and on each timer tick. */
export const heartbeatSchema = z.strictObject({ count: z.int().nonnegative() }).readonly()

/** A shared stream carries independent snapshots for the currently held resource URIs. */
export const resourceSubscriptionSchema = z.strictObject({
  addresses: z.array(z.string().min(1)).min(1).readonly(),
}).readonly()
const resourceResult = resultSchema(modelingResourcePayloadSchema)

/** Exact authenticated stream routes owned by modeling. */
export const MODELING_STREAM_ROUTES = {
  '/api/modeling/stream/heartbeat': resultSchema(heartbeatSchema),
  '/api/modeling/stream/skills': resultSchema(skillTreeSnapshotSchema),
  '/api/modeling/stream/resource': resourceResult,
  '/api/modeling/stream/resources': resultSchema(z.strictObject({
    address: z.string().min(1), result: resourceResult,
  }).readonly()),
  '/api/modeling/stream/hitl': resultSchema(z.array(sessionPendingHitlSchema).readonly()),
} as const satisfies Readonly<Record<`/api/modeling/stream/${string}`, z.ZodType>>

/** Exact authenticated upload routes owned by modeling. */
export const MODELING_UPLOAD_ROUTES = {
  '/api/modeling/upload/skill-zip': resultSchema(skillImportPreviewSchema),
  '/api/modeling/upload/baseline-doc': resultSchema(projectBaselineSchema),
  '/api/modeling/upload/template-input': resultSchema(templateFileSchema),
} as const satisfies Readonly<Record<`/api/modeling/upload/${string}`, z.ZodType>>
