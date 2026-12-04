/** Defines the six Host-owned domains and closes each handle with its owning effect. */
import type { Context } from '@deepseek-ai/cordis'
import type { DomainSpec } from '@deepseek-ai/dsh-storage-domain'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import {
  auditRecordSchema, modelingProjectRecordSchema, promptTemplateSpecSchema,
  skillFolderRecordSchema, skillMetaRecordSchema, workflowDefinitionSchema, workflowRecordSchema, workflowRunCheckpointSchema,
} from '@modeling/dsh-modeling-protocol'

/** Domain specifications for durable platform records. */
const modelingDomainSpecs: readonly DomainSpec[] = [
  {
    name: 'modeling_skills', version: 1,
    tables: {
      folders: domainTable<string, unknown>(skillFolderRecordSchema),
      skill_meta: domainTable<string, unknown>(skillMetaRecordSchema),
    },
  },
  {
    name: 'modeling_workflows', version: 1,
    tables: {
      workflows: domainTable<string, unknown>(workflowRecordSchema),
      versions: domainTable<string, unknown>(workflowDefinitionSchema),
    },
  },
  { name: 'modeling_workflow_runs', version: 1, tables: { runs: domainTable<string, unknown>(workflowRunCheckpointSchema) } },
  { name: 'modeling_templates', version: 1, tables: { templates: domainTable<string, unknown>(promptTemplateSpecSchema) } },
  { name: 'modeling_projects', version: 1, tables: { projects: domainTable<string, unknown>(modelingProjectRecordSchema) } },
  { name: 'modeling_audit', version: 1, tables: { records: domainTable<string, unknown>(auditRecordSchema) } },
]

/**
 * Schedules opening and closing of the Host domain handles on the owning Cordis context.
 * @param ctx - Host context equipped with the storage domain facility.
 */
export function openModelingDomains(ctx: Context): void {
  const domains = modelingDomainSpecs.map(defineDomain)
  const storage = ctx.storageDomain
  ctx.effect(async function* () {
    for (const spec of domains) {
      const domain = await storage.open(spec)
      yield () => domain.close()
    }
  }, 'modeling-core: storage domains')
}
