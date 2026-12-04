/** Host plugin entry for project versioning, the workspace guard and native Skill assets. */
import type { Context } from '@deepseek-ai/cordis'
// Adds the Host Connection service type to Cordis.
import type {} from '@deepseek-ai/dsh-client-connection'
import { dshHomePath } from '@deepseek-ai/dsh-home-paths'
// Adds the native Skill registry and catalog change notification to Cordis.
import type {} from '@deepseek-ai/dsh-skill'
// Adds the native monotonic Tool guard to Cordis.
import type {} from '@deepseek-ai/dsh-tools'
import { z } from 'zod'

import { ProjectVersionStore } from './projects/version-store.ts'
import { ModelingWorkspaceGuard } from './projects/workspace-guard.ts'
import { ModelingSkillCatalogService } from './skills/catalog-service.ts'
import { openModelingDomains } from './storage/domains.ts'
import { registerProjectRoutes } from './transport/project-routes.ts'
import { ModelingHostTransport, registerHealthChecks } from './transport/rpc-bridge.ts'
import { bindNativeSkillSync, registerSkillRoutes } from './transport/skill-routes.ts'
import { registerBaselineUpload, registerSkillUpload } from './transport/upload-routes.ts'

/** Cordis diagnostic name for the Host plugin. */
export const name = 'modeling-core'
/** Services required on the Host before activation. */
export const inject = ['storageDomain', 'connection', 'tools', 'workingDirectory', 'skills']

/** Retention settings for workspace version history. */
export const Config = z.object({
  retainRecentRuns: z.int().nonnegative().default(20),
}).prefault({}).readonly()

/**
 * Opens modeling persistence and attaches authenticated routes and the native Tool guard.
 * @param ctx - context supplied by Harness Host.
 * @param config - validated retention settings.
 */
export function apply(ctx: Context, config: z.infer<typeof Config>): void {
  const transport = new ModelingHostTransport(ctx, ctx.connection)
  registerHealthChecks(transport)
  openModelingDomains(ctx, (projects) => {
    const versions = new ProjectVersionStore(projects, config.retainRecentRuns)
    const guard = new ModelingWorkspaceGuard(projects, ctx.workingDirectory)
    ctx.effect(() => ctx.tools.guard(guard.check), 'modeling-core: original baseline guard')
    registerProjectRoutes(transport, projects, versions)
    registerBaselineUpload(transport, versions)
  }, async function* (domain) {
    const catalog = new ModelingSkillCatalogService(
      domain.table('folders'), domain.table('skill_meta'), ctx.skills, dshHomePath('skills'),
      (error) => { ctx.logger.error('Modeling Skill catalog failed', { error }) },
    )
    yield () => catalog.close()
    await bindNativeSkillSync(ctx, catalog)
    registerSkillRoutes(transport, catalog)
    registerSkillUpload(transport, catalog)
  })
}
