/** Exposes the Phase 3 template operations through the authenticated Host transport. */
import { templateInputUploadQuerySchema } from '@modeling/dsh-modeling-protocol'

import { pathKey, projectError, workspaceRootPath } from '../projects/path-safety.ts'
import type { ModelingPromptTemplateService } from '../templates/template-service.ts'
import type { ModelingHostTransport } from './rpc-bridge.ts'

interface SessionWorkspace {
  readonly cwd?: string
  readonly parentSession?: string
}
type ResolveSessionWorkspace = (sessionId: string, signal: AbortSignal) => Promise<SessionWorkspace | undefined>

/**
 * Adds template RPC and stream upload endpoints bound to the requesting Session.
 * @param transport - owner-authenticated route registrar.
 * @param service - Host template catalog and compiler.
 * @param sessionWorkspace - native Session header resolver.
 */
export function registerTemplateRoutes(
  transport: ModelingHostTransport, service: ModelingPromptTemplateService, sessionWorkspace: ResolveSessionWorkspace,
): void {
  async function verifyWorkspace(sessionId: string, workspaceRoot: string, signal: AbortSignal): Promise<SessionWorkspace> {
    const session = await sessionWorkspace(sessionId, signal)
    if (session?.cwd === undefined) throw projectError('NOT_FOUND', 'Session has no workspace directory', { sessionId })
    if (pathKey(workspaceRootPath(session.cwd)) !== pathKey(workspaceRootPath(workspaceRoot))) {
      throw projectError('CONFLICT', 'The template workspace is different from the session workspace', { sessionId })
    }
    return session
  }

  transport.register('modeling.templates.list', () => Promise.resolve(service.list()))
  transport.register('modeling.templates.resolveAutoContext', async ({ sessionId, workspaceRoot }, { signal }) => {
    if (sessionId !== undefined) await verifyWorkspace(sessionId, workspaceRoot, signal)
    return service.resolveAutoContext(workspaceRoot, signal)
  })
  transport.register('modeling.templates.compilePreview', (draft, { signal }) => service.compilePreview(draft, signal))
  transport.register('modeling.templates.compileAndPreparePrompt', async ({ sessionId, draft }, { signal }) => {
    const session = await verifyWorkspace(sessionId, draft.workspaceRoot, signal)
    return service.compileAndPreparePrompt(draft, session.parentSession === undefined, signal)
  })
  transport.registerUpload('/api/modeling/upload/template-input', async (request, signal) => {
    const query = templateInputUploadQuerySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams))
    if (!query.success || request.body === null) throw projectError('INVALID_INPUT', 'Expected an addressed template file upload')
    await verifyWorkspace(query.data.sessionId, query.data.workspaceRoot, signal)
    return service.uploadInput(query.data, request.body, signal)
  })
}
