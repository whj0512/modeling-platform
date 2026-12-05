/** Defines the six Host-owned storage domains and scopes their handles to the plugin. */
import type { Context } from '@deepseek-ai/cordis'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import type { Domain } from '@deepseek-ai/dsh-storage-domain'
import {
  auditRecordSchema, modelingProjectRecordSchema, promptTemplateSpecSchema,
  skillFolderRecordSchema, skillMetaRecordSchema, workflowDefinitionSchema, workflowRecordSchema, workflowRunCheckpointSchema,
} from '@modeling/dsh-modeling-protocol'
import type { AuditId, AuditRecord, ModelingProjectRecord, ProjectId, PromptTemplateSpec, SkillFolderRecord, SkillMetaRecord, SkillName } from '@modeling/dsh-modeling-protocol'
import type { RunId, WorkflowDefinition, WorkflowId, WorkflowRecord, WorkflowRunCheckpoint } from '@modeling/dsh-modeling-protocol'

import { ModelingProjectService } from '../projects/project-service.ts'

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
type AttachSkills = (domain: Domain<typeof skillsSpec>) => AsyncGenerator<() => Promise<void>, void>
type AttachProjects = (service: ModelingProjectService, templates: Domain<typeof templateSpec>) => Promise<void>
type AttachWorkflows = (
  service: ModelingProjectService, tables: {
    readonly workflows: Domain<typeof workflowsSpec>
    readonly runs: Domain<typeof runsSpec>
    readonly skills: Domain<typeof skillsSpec>
    readonly templates: Domain<typeof templateSpec>
  },
) => AsyncGenerator<() => Promise<void>, void>

/**
 * Opens the native domains and closes each handle with its owning effect.
 * @param ctx - Host context equipped with the storage domain facility.
 * @param attachProjects - optional project and template registrations backed by the opened tables.
 * @param attachSkills - optional lifecycle for the native Skill catalog backed by the opened domain.
 * @param attachWorkflows - optional workflow Host lifecycle.
 */
export function openModelingDomains(
  ctx: Context,
  attachProjects?: AttachProjects,
  attachSkills?: AttachSkills,
  attachWorkflows?: AttachWorkflows,
): void {
  const storage = ctx.storageDomain
  ctx.effect(async function* () {
    const skills = await storage.open(skillsSpec)
    yield () => skills.close()
    const workflows = await storage.open(workflowsSpec)
    yield () => workflows.close()
    const runs = await storage.open(runsSpec)
    yield () => runs.close()
    const templates = await storage.open(templateSpec)
    yield () => templates.close()
    const projects = await storage.open(projectSpec)
    yield () => projects.close()
    const audit = await storage.open(auditSpec)
    yield () => audit.close()
    if (attachProjects !== undefined || attachWorkflows !== undefined) {
      const service = new ModelingProjectService(projects.table('projects'), audit.table('records'))
      yield () => service.close()
      await attachProjects?.(service, templates)
      if (attachWorkflows !== undefined) yield* attachWorkflows(service, { workflows, runs, skills, templates })
    }
    if (attachSkills !== undefined) yield* attachSkills(skills)
  }, 'modeling-core: storage domains')
}
