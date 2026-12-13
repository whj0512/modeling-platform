/** Owns in-memory, single-use GraphDB grants and durable Root Session audit decisions. */
import { createHash, randomBytes } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { auditIdSchema, graphdbRepoIdSchema, jsonValueSchema } from '@modeling/dsh-modeling-protocol'
import type { AuthorizationScopeTokenPayload, GraphdbOperation, HitlScope, ModelingRpcRequest, RunId, WorkflowRunCheckpoint } from '@modeling/dsh-modeling-protocol'

import { normalizeGraphdbBaseUrl } from '../ontology-graph/graphdb-admin-service.ts'
import { projectError } from '../projects/path-safety.ts'
import type { ModelingProjectService } from '../projects/project-service.ts'

type GraphdbScope = Extract<HitlScope, { kind: 'graphdb-auth' }>['scope']
type Use = Omit<AuthorizationScopeTokenPayload, 'expiresAt'>
type Decision = ModelingRpcRequest<'modeling.workflows.resolveHitl'>

/** Signs off each presented scope before permitting one outbound action per granted operation. */
export class ModelingHitlAuthorization {
  private readonly tokens = new Map<string, AuthorizationScopeTokenPayload>()

  /**
   * Binds the authorization service to the native audit domain.
   * @param projects - project audit writer.
   * @param ttlMs - lifetime of an unused grant.
   */
  constructor(private readonly projects: Pick<ModelingProjectService, 'appendAudit'>, private readonly ttlMs = 300_000) {}

  /**
   * Audits a Root Session decision against the durable pending request and returns the effective scope.
   * @param run - current suspended run.
   * @param decision - decision provided by its authenticated composer.
   * @returns the audited scope (with any user-confirmed GraphDB destination).
   */
  async record(run: WorkflowRunCheckpoint, decision: Decision): Promise<HitlScope> {
    const request = run.pendingHitl
    if (request === undefined || decision.gateId !== request.gateId) throw projectError('CONFLICT', 'Human decision is no longer pending')
    let scope = request.scopeDetail
    let requestedDestination: { readonly repoUrl: string; readonly repoId: string } | undefined
    if (decision.decision === 'approved' && request.scopeDetail.kind === 'graphdb-auth') {
      const requested = request.scopeDetail.scope
      const confirmed = decision.confirmedScope
      if (confirmed?.kind !== 'graphdb-auth'
        || !isDeepStrictEqual(confirmed.scope.allowedOps, requested.allowedOps)
        || !isDeepStrictEqual(confirmed.scope.forbiddenOps, requested.forbiddenOps)) {
        throw projectError('AUTHORIZATION_REQUIRED', 'Confirm the exact GraphDB operation scope displayed in the composer')
      }
      const parsedUrl = normalizeGraphdbBaseUrl(confirmed.scope.repoUrl)
      const normalizedUrl = parsedUrl.origin + (parsedUrl.pathname === '/' ? '' : parsedUrl.pathname.replace(/\/+$/, ''))
      const parsedRepoId = graphdbRepoIdSchema.safeParse(confirmed.scope.repoId.trim())
      if (!parsedRepoId.success) {
        throw projectError('INVALID_INPUT', 'Provide a valid GraphDB repository ID')
      }
      scope = {
        kind: 'graphdb-auth',
        scope: { ...requested, repoUrl: normalizedUrl, repoId: parsedRepoId.data },
      }
      if (normalizedUrl !== requested.repoUrl || parsedRepoId.data !== requested.repoId) {
        requestedDestination = { repoUrl: requested.repoUrl, repoId: requested.repoId }
      }
    }
    const id = auditIdSchema.parse('audit-' + createHash('sha256').update(run.runId + ':' + request.gateId).digest('hex'))
    await this.projects.appendAudit({
      projectId: run.projectId, sessionId: run.sessionId, runId: run.runId,
      category: scope.kind === 'graphdb-auth' ? 'graphdb-auth' : 'hitl-confirm',
      actor: 'root-session-user', targetResource: scope.kind === 'graphdb-auth' ? scope.scope.repoUrl + '/' + scope.scope.repoId : request.stagePath,
      scopeSummary: scope.kind === 'graphdb-auth' ? scope.scope.allowedOps.join(', ') : scope.summary,
      decision: decision.decision,
      details: {
        gateId: request.gateId, stagePath: request.stagePath, scopeDetail: jsonValueSchema.parse(scope),
        ...(requestedDestination === undefined ? {} : { requestedDestination }),
        ...(decision.note === undefined ? {} : { note: decision.note }),
      },
    }, id)
    return scope
  }

  /**
   * Issues opaque tokens for one audited scope, outside the durable run record.
   * @param runId - approved run.
   * @param scope - shown and confirmed GraphDB scope.
   * @returns the Host-only capability string for each permitted operation.
   */
  issueScopeToken(runId: RunId, scope: GraphdbScope): ReadonlyMap<GraphdbOperation, string> {
    const issued = new Map<GraphdbOperation, string>()
    const expiresAt = new Date(Date.now() + this.ttlMs).toISOString()
    for (const operation of new Set(scope.allowedOps)) {
      if (scope.forbiddenOps.includes(operation)) continue
      const token = randomBytes(32).toString('base64url')
      this.tokens.set(token, { runId, repoUrl: scope.repoUrl, repoId: scope.repoId, operationScope: operation, expiresAt })
      issued.set(operation, token)
    }
    return issued
  }

  /**
   * Atomically consumes a token bound to the exact operation and repository.
   * @param token - Host-owned capability.
   * @param use - operation about to run.
   */
  consume(token: string | undefined, use: Use): void {
    const payload = token === undefined ? undefined : this.tokens.get(token)
    if (token === undefined || payload === undefined || Date.parse(payload.expiresAt) <= Date.now()
      || payload.runId !== use.runId || payload.repoId !== use.repoId || payload.repoUrl !== use.repoUrl
      || payload.operationScope !== use.operationScope) {
      throw projectError('AUTHORIZATION_REQUIRED', 'GraphDB operation requires an unused, matching Root Session authorization')
    }
    this.tokens.delete(token)
  }

  /**
   * Revokes all unspent capabilities after cancellation or settlement.
   * @param runId - owning run.
   */
  revoke(runId: RunId): void {
    for (const [token, payload] of this.tokens) if (payload.runId === runId) this.tokens.delete(token)
  }
}
