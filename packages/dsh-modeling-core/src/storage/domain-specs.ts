/** Shared native domain declarations for Host activation and offline import. */
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import {
  auditRecordSchema, modelingProjectRecordSchema, promptTemplateSpecSchema,
  skillFolderRecordSchema, skillMetaRecordSchema, workflowDefinitionSchema, workflowRecordSchema, workflowRunCheckpointSchema,
} from '@modeling/dsh-modeling-protocol'
import type { AuditId, AuditRecord, ModelingProjectRecord, ProjectId, PromptTemplateSpec, SkillFolderRecord, SkillMetaRecord, SkillName } from '@modeling/dsh-modeling-protocol'
import type { RunId, WorkflowDefinition, WorkflowId, WorkflowRecord, WorkflowRunCheckpoint } from '@modeling/dsh-modeling-protocol'

const skillsSpec = defineDomain({
  name: 'modeling_skills', version: 1,
  tables: {
    folders: domainTable<string, SkillFolderRecord>(skillFolderRecordSchema),
    skill_meta: domainTable<SkillName, SkillMetaRecord>(skillMetaRecordSchema),
  },
})

const workflowsSpec = defineDomain({
  name: 'modeling_workflows', version: 1,
  tables: {
    workflows: domainTable<WorkflowId, WorkflowRecord>(workflowRecordSchema),
    versions: domainTable<string, WorkflowDefinition>(workflowDefinitionSchema),
  },
})
const runsSpec = defineDomain({
  name: 'modeling_workflow_runs', version: 1, tables: { runs: domainTable<RunId, WorkflowRunCheckpoint>(workflowRunCheckpointSchema) },
})
const templateSpec = defineDomain({
  name: 'modeling_templates', version: 1, tables: { templates: domainTable<string, PromptTemplateSpec>(promptTemplateSpecSchema) },
})

const projectSpec = defineDomain({
  name: 'modeling_projects', version: 1, tables: { projects: domainTable<ProjectId, ModelingProjectRecord>(modelingProjectRecordSchema) },
})
const auditSpec = defineDomain({
  name: 'modeling_audit', version: 1, tables: { records: domainTable<AuditId, AuditRecord>(auditRecordSchema) },
})

/** Read-only admission uses the exact same schemas as the Host without opening any write handles. */
export const modelingDomainSpecs = { skillsSpec, workflowsSpec, runsSpec, templateSpec, projectSpec, auditSpec } as const
