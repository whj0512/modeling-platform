/** Defines the six Host-owned storage domains and scopes their handles to the plugin. */
import type { Context } from '@deepseek-ai/cordis'
import type { Domain } from '@deepseek-ai/dsh-storage-domain'
import { ModelingProjectService } from '../projects/project-service.ts'
import { modelingDomainSpecs } from './domain-specs.ts'

const { skillsSpec, workflowsSpec, runsSpec, templateSpec, projectSpec, auditSpec } = modelingDomainSpecs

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
