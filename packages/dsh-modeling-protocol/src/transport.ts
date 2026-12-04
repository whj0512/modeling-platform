/** Endpoint-owned request, result and stream frame contracts. */
import { z } from 'zod'

import { auditRecordSchema } from './audit.ts'
import { identifierSchema, jsonObjectSchema, jsonRowsSchema, resultSchema } from './common.ts'
import { baselineIdSchema, projectIdSchema, runIdSchema, snapshotIdSchema, workflowIdSchema } from './identities.ts'
import { graphdbConfigSchema, graphdbSyncRecordSchema, modelingProjectRecordSchema, projectBaselineSchema, projectSnapshotManifestSchema, relativePathSchema, snapshotScopeSchema, snapshotTriggerSchema } from './projects.ts'
import { skillFolderRecordSchema, skillMetaRecordSchema, skillNameSchema, skillRelationSchema } from './skills.ts'
import { promptTemplateSpecSchema, templateCompileDraftSchema } from './templates.ts'
import { hitlScopeSchema, pendingHitlSchema, workflowDefinitionSchema, workflowRecordSchema, workflowRunCheckpointSchema, workflowStatusSchema } from './workflows.ts'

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
}).readonly()
const resourceDiff = z.strictObject({
  projectId: projectIdSchema, left: relativePathSchema, right: relativePathSchema, mode: z.enum(['chunks', 'text']),
}).readonly()

const skillTree = z.strictObject({
  folders: z.array(skillFolderRecordSchema).readonly(),
  skillMeta: z.array(skillMetaRecordSchema).readonly(),
}).readonly()

/** Unary endpoint registry. Phase 0 installs only the ping handler. */
export const MODELING_RPC_ENDPOINTS = {
  'modeling.ping': endpoint(empty, z.strictObject({ message: z.literal('pong') }).readonly()),
  'modeling.skills.getTreeSnapshot': endpoint(empty, skillTree),
  'modeling.skills.createFolder': endpoint(z.strictObject({
    parentId: identifierSchema.nullable(), name: z.string().min(1), description: z.string().optional(),
  }).readonly(), skillFolderRecordSchema),
  'modeling.skills.renameFolder': endpoint(folder.unwrap().extend({ name: z.string().min(1) }).readonly(), skillFolderRecordSchema),
  'modeling.skills.deleteFolder': endpoint(folder, done),
  'modeling.skills.moveSkill': endpoint(skill.unwrap().extend(folder.unwrap().shape).readonly(), skillMetaRecordSchema),
  'modeling.skills.getDetail': endpoint(skill, skillMetaRecordSchema),
  'modeling.skills.readPackageFile': endpoint(skill.unwrap().extend({ path: relativePathSchema }).readonly(), z.strictObject({ content: z.string() }).readonly()),
  'modeling.skills.getRelationGraph': endpoint(empty, z.strictObject({ nodes: jsonRowsSchema, edges: jsonRowsSchema }).readonly()),
  'modeling.skills.setCustomRelations': endpoint(skill.unwrap().extend({ customRelations: z.array(skillRelationSchema).readonly() }).readonly(), skillMetaRecordSchema),
  'modeling.skills.inspectDeleteImpact': endpoint(skill, z.array(workflowRecordSchema).readonly()),
  'modeling.skills.archiveSkill': endpoint(skill, skillMetaRecordSchema),
  'modeling.skills.restoreSkill': endpoint(skill, skillMetaRecordSchema),
  'modeling.skills.deleteSkill': endpoint(skill, done),
  'modeling.templates.list': endpoint(empty, z.array(promptTemplateSpecSchema).readonly()),
  'modeling.templates.resolveAutoContext': endpoint(workspace, jsonObjectSchema),
  'modeling.templates.compilePreview': endpoint(templateCompileDraftSchema, prompt),
  'modeling.templates.compileAndPreparePrompt': endpoint(z.strictObject({
    sessionId: z.string().min(1), draft: templateCompileDraftSchema,
  }).readonly(), prompt),
  'modeling.workflows.list': endpoint(z.strictObject({ status: workflowStatusSchema.optional() }).readonly(), z.array(workflowRecordSchema).readonly()),
  'modeling.workflows.getVersion': endpoint(workflow.unwrap().extend({ version: z.string().min(1) }).readonly(), workflowDefinitionSchema),
  'modeling.workflows.saveDraft': endpoint(workflowDefinitionSchema, workflowDefinitionSchema),
  'modeling.workflows.dryRun': endpoint(workflowDefinitionSchema, z.strictObject({ issues: jsonRowsSchema }).readonly()),
  'modeling.workflows.publish': endpoint(workflow.unwrap().extend({ version: z.string().min(1) }).readonly(), workflowDefinitionSchema),
  'modeling.workflows.archive': endpoint(workflow, workflowRecordSchema),
  'modeling.workflows.delete': endpoint(workflow, done),
  'modeling.workflows.getRunDetail': endpoint(run, workflowRunCheckpointSchema),
  'modeling.workflows.resolveHitl': endpoint(run.unwrap().extend({
    gateId: identifierSchema, decision: z.enum(['approved', 'rejected']), confirmedScope: hitlScopeSchema.optional(), note: z.string().optional(),
  }).readonly(), workflowRunCheckpointSchema),
  'modeling.workflows.retryBatchItem': endpoint(run.unwrap().extend({
    stagePath: z.string().min(1), itemKey: z.string().min(1),
  }).readonly(), workflowRunCheckpointSchema),
  'modeling.workflows.cancelRun': endpoint(run, workflowRunCheckpointSchema),
  'modeling.projects.resolveByWorkspace': endpoint(workspace, modelingProjectRecordSchema),
  'modeling.projects.updateGraphdbConfig': endpoint(project.unwrap().extend({ graphdbConfig: graphdbConfigSchema }).readonly(), modelingProjectRecordSchema),
  'modeling.projects.registerReadonlyBaseline': endpoint(project.unwrap().extend({
    baselineId: baselineIdSchema, paths: z.array(relativePathSchema).min(1).readonly(),
  }).readonly(), modelingProjectRecordSchema),
  'modeling.projects.listBaselines': endpoint(project, z.array(projectBaselineSchema).readonly()),
  'modeling.projects.switchBaseline': endpoint(project.unwrap().extend({ baselineId: baselineIdSchema }).readonly(), modelingProjectRecordSchema),
  'modeling.projects.listSnapshots': endpoint(project.unwrap().extend({ featureDir: relativePathSchema.optional() }).readonly(), z.array(projectSnapshotManifestSchema).readonly()),
  'modeling.projects.createSnapshot': endpoint(project.unwrap().extend({ trigger: snapshotTriggerSchema, scope: snapshotScopeSchema }).readonly(), projectSnapshotManifestSchema),
  'modeling.projects.diffSnapshots': endpoint(diff, z.strictObject({
    added: z.array(relativePathSchema).readonly(), removed: z.array(relativePathSchema).readonly(),
    modified: z.array(relativePathSchema).readonly(), document: jsonObjectSchema.optional(),
  }).readonly()),
  'modeling.projects.rollbackSnapshot': endpoint(project.unwrap().extend({ snapshotId: snapshotIdSchema, scope: snapshotScopeSchema }).readonly(), projectSnapshotManifestSchema),
  'modeling.projects.getGraphdbSyncStatus': endpoint(project, z.strictObject({
    status: z.enum(['synced', 'stale', 'never-synced']), syncRecord: graphdbSyncRecordSchema.optional(),
  }).readonly()),
  'modeling.projects.listAuditRecords': endpoint(project.unwrap().extend({ limit: z.int().positive().optional() }).readonly(), z.array(auditRecordSchema).readonly()),
  'modeling.artifacts.getRtmSnapshot': endpoint(project.unwrap().extend({ feature: relativePathSchema.optional() }).readonly(), jsonObjectSchema),
  'modeling.artifacts.getProjectGraphSnapshot': endpoint(project, jsonObjectSchema),
  'modeling.artifacts.getDiffSnapshot': endpoint(resourceDiff, jsonObjectSchema),
} as const

type EndpointRegistry = typeof MODELING_RPC_ENDPOINTS
/** Names reserved for modeling unary RPC. */
export type ModelingRpcEndpoint = keyof EndpointRegistry
/** Validated request for an endpoint. */
export type ModelingRpcRequest<Name extends ModelingRpcEndpoint> = z.infer<EndpointRegistry[Name]['request']>
/** Validated result for an endpoint. */
export type ModelingRpcResult<Name extends ModelingRpcEndpoint> = z.infer<EndpointRegistry[Name]['response']>

/** Monotonic heartbeat snapshot emitted on connect and on each timer tick. */
export const heartbeatSchema = z.strictObject({ count: z.int().nonnegative() }).readonly()

/** Exact authenticated stream routes owned by modeling. */
export const MODELING_STREAM_ROUTES = {
  '/api/modeling/stream/heartbeat': resultSchema(heartbeatSchema),
  '/api/modeling/stream/skills': resultSchema(skillTree),
  '/api/modeling/stream/resource': resultSchema(z.union([workflowRunCheckpointSchema, jsonObjectSchema])),
  '/api/modeling/stream/hitl': resultSchema(z.array(pendingHitlSchema).readonly()),
} as const

/** Exact authenticated upload routes owned by modeling. */
export const MODELING_UPLOAD_ROUTES = {
  '/api/modeling/upload/skill-zip': resultSchema(skillMetaRecordSchema),
  '/api/modeling/upload/baseline-doc': resultSchema(projectBaselineSchema),
} as const
