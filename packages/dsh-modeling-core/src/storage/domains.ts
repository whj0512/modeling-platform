/** Defines the six Host-owned storage domains and scopes their handles to the plugin. */
import type { Context } from '@deepseek-ai/cordis'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import type { Domain } from '@deepseek-ai/dsh-storage-domain'
import {
  auditRecordSchema, modelingProjectRecordSchema, promptTemplateSpecSchema,
  skillFolderRecordSchema, skillMetaRecordSchema, workflowDefinitionSchema, workflowRecordSchema, workflowRunCheckpointSchema,
} from '@modeling/dsh-modeling-protocol'
import type { AuditId, AuditRecord, ModelingProjectRecord, ProjectId, SkillFolderRecord, SkillMetaRecord, SkillName } from '@modeling/dsh-modeling-protocol'

import { ModelingProjectService } from '../projects/project-service.ts'

const skillsSpec = defineDomain({
  name: 'modeling_skills', version: 1,
  tables: {
    folders: domainTable<string, SkillFolderRecord>(skillFolderRecordSchema),
    skill_meta: domainTable<SkillName, SkillMetaRecord>(skillMetaRecordSchema),
  },
})

const assets = [
  defineDomain({
    name: 'modeling_workflows', version: 1,
    tables: {
      workflows: domainTable<string, unknown>(workflowRecordSchema),
      versions: domainTable<string, unknown>(workflowDefinitionSchema),
    },
  }),
  defineDomain({ name: 'modeling_workflow_runs', version: 1, tables: { runs: domainTable<string, unknown>(workflowRunCheckpointSchema) } }),
  defineDomain({ name: 'modeling_templates', version: 1, tables: { templates: domainTable<string, unknown>(promptTemplateSpecSchema) } }),
]

const projectSpec = defineDomain({
  name: 'modeling_projects', version: 1, tables: { projects: domainTable<ProjectId, ModelingProjectRecord>(modelingProjectRecordSchema) },
})
const auditSpec = defineDomain({
  name: 'modeling_audit', version: 1, tables: { records: domainTable<AuditId, AuditRecord>(auditRecordSchema) },
})
type AttachSkills = (domain: Domain<typeof skillsSpec>) => AsyncGenerator<() => Promise<void>, void>

/**
 * Opens the native domains and closes each handle with its owning effect.
 * @param ctx - Host context equipped with the storage domain facility.
 * @param attachProjects - optional registrations that consume the live project and audit tables.
 * @param attachSkills - optional lifecycle for the native Skill catalog backed by the opened domain.
 */
export function openModelingDomains(
  ctx: Context,
  attachProjects?: (service: ModelingProjectService) => void,
  attachSkills?: AttachSkills,
): void {
  const storage = ctx.storageDomain
  ctx.effect(async function* () {
    const skills = await storage.open(skillsSpec)
    yield () => skills.close()
    for (const spec of assets) {
      const domain = await storage.open(spec)
      yield () => domain.close()
    }
    const projects = await storage.open(projectSpec)
    yield () => projects.close()
    const audit = await storage.open(auditSpec)
    yield () => audit.close()
    if (attachProjects !== undefined) {
      const service = new ModelingProjectService(projects.table('projects'), audit.table('records'))
      yield () => service.close()
      attachProjects(service)
    }
    if (attachSkills !== undefined) yield* attachSkills(skills)
  }, 'modeling-core: storage domains')
}
