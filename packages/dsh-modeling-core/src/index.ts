/** Host plugin entry for the authenticated project services and monotonic workspace guard. */
import type { Context } from '@deepseek-ai/cordis'
// Adds the Host Connection service type to Cordis.
import type {} from '@deepseek-ai/dsh-client-connection'
// Adds the native monotonic Tool guard to Cordis.
import type {} from '@deepseek-ai/dsh-tools'
import { z } from 'zod'

import { ProjectVersionStore } from './projects/version-store.ts'
import { ModelingWorkspaceGuard } from './projects/workspace-guard.ts'
import { openModelingDomains } from './storage/domains.ts'
import { registerProjectRoutes } from './transport/project-routes.ts'
import { ModelingHostTransport, registerHealthChecks } from './transport/rpc-bridge.ts'
import { registerBaselineUpload } from './transport/upload-routes.ts'

/** Cordis diagnostic name for the Host plugin. */
export const name = 'modeling-core'
/** Services required on the Host before activation. */
export const inject = ['storageDomain', 'connection', 'tools', 'workingDirectory']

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
  })
}
