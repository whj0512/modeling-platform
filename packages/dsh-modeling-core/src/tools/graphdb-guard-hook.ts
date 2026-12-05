/** Binds protected GraphDB operations to Host-held capabilities before dispatch. */
import type { ToolGuard } from '@deepseek-ai/dsh-tools'
import { MODELING_ERROR_CODES } from '@modeling/dsh-modeling-protocol'
import type { AuthorizationScopeTokenPayload } from '@modeling/dsh-modeling-protocol'

import type { ModelingHitlAuthorization } from '../workflows/hitl-auth.ts'

const protectedSkills = new Set(['graphdb-upload', 'relation-inference', 'requirement-to-ontology'])
const reservedTools = new Set(['modeling_graphdb_upload', 'modeling_graphdb_inference', ...protectedSkills])

/** Blocks direct model calls to the privileged operations reserved for the workflow engine. */
export const graphdbToolGuard: ToolGuard = ({ name, arguments: args }) => {
  const skill = name === 'skill' && typeof args === 'object' && args !== null && 'name' in args ? args.name : undefined
  if (reservedTools.has(name) || typeof skill === 'string' && protectedSkills.has(skill)) {
    return '[' + MODELING_ERROR_CODES.AUTHORIZATION_REQUIRED + '] Approve the operation in the Root Session workflow composer.'
  }
  return undefined
}

/**
 * Validates and consumes the Host grant before any GraphDB request or script can start.
 * @param authorization - authorization owner.
 * @param token - candidate Host-only capability.
 * @param use - exact destination and requested operation.
 * @param execute - trusted adapter for that operation.
 * @returns confirmed adapter result.
 */
export async function runAuthorizedGraphdb<T>(
  authorization: Pick<ModelingHitlAuthorization, 'consume'>, token: string | undefined,
  use: Omit<AuthorizationScopeTokenPayload, 'expiresAt'>, execute: () => Promise<T>,
): Promise<T> {
  authorization.consume(token, use)
  return execute()
}
