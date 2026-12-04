/** Host plugin entry for modeling storage and the authenticated transport bridge. */
import type { Context } from '@deepseek-ai/cordis'
// Adds the Host's Connection service type to Cordis.
import type {} from '@deepseek-ai/dsh-client-connection'

import { openModelingDomains } from './storage/domains.ts'
import { ModelingHostTransport, registerHealthChecks } from './transport/rpc-bridge.ts'

/** Cordis diagnostic name for the Host plugin. */
export const name = 'modeling-core'
/** Services required on the Host before activation. */
export const inject = ['storageDomain', 'connection']

/**
 * Opens modeling persistence and attaches the transitively authenticated RPC and SSE endpoints.
 * @param ctx - context supplied by Harness Host.
 */
export function apply(ctx: Context): void {
  openModelingDomains(ctx)
  const transport = new ModelingHostTransport(ctx, ctx.connection)
  transport.mount()
  registerHealthChecks(transport)
}
