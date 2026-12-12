/** Registers authenticated unary operations and committed workflow streams. */
import { MODELING_ERROR_CODES, parseModelingResourceUri, runIdSchema } from '@modeling/dsh-modeling-protocol'
import type { ModelingWorkflowEngine } from '../workflows/workflow-engine.ts'
import type { ModelingWorkflowService } from '../workflows/workflow-service.ts'
import type { ModelingHostTransport } from './rpc-bridge.ts'

function stream(
  engine: ModelingWorkflowEngine, signal: AbortSignal, emit: () => void,
): Promise<void> {
  if (signal.aborted) return Promise.resolve()
  return new Promise((resolve) => {
    const change = () => { emit() }
    const unsubscribe = engine.subscribe(change)
    signal.addEventListener('abort', () => { unsubscribe(); resolve() }, { once: true })
    emit()
  })
}

/**
 * Installs the workflow transport with native authentication and cancellation.
 * @param transport - exact authenticated Host transport.
 * @param workflows - durable workflow catalog.
 * @param engine - current workflow execution and replay.
 */
export function registerWorkflowRoutes(
  transport: ModelingHostTransport, workflows: ModelingWorkflowService, engine: ModelingWorkflowEngine,
): void {
  transport.register('modeling.workflows.list', ({ status }) => Promise.resolve(workflows.list(status)))
  transport.register('modeling.workflows.getVersion', ({ workflowId, version }) => Promise.resolve(workflows.getVersion(workflowId, version)))
  transport.register('modeling.workflows.listVersions', ({ workflowId }) => Promise.resolve(workflows.listVersions(workflowId)))
  transport.register('modeling.workflows.getReferences', ({ workflowId }) => Promise.resolve(workflows.getReferences(workflowId)))
  transport.register('modeling.workflows.listEvaluators', () => Promise.resolve(workflows.listEvaluators()))
  transport.register('modeling.workflows.saveDraft', definition => workflows.saveDraft(definition))
  transport.register('modeling.workflows.dryRun', definition => Promise.resolve({ issues: workflows.dryRun(definition) }))
  transport.register('modeling.workflows.publish', ({ workflowId, version }) => workflows.publish(workflowId, version))
  transport.register('modeling.workflows.previewTemplate', definition => Promise.resolve(workflows.previewTemplate(definition)))
  transport.register('modeling.workflows.publishRelease', request => workflows.publishRelease(request))
  transport.register('modeling.workflows.archive', ({ workflowId }) => workflows.archive(workflowId))
  transport.register('modeling.workflows.delete', async ({ workflowId }) => { await workflows.delete(workflowId); return null })
  transport.register('modeling.workflows.getRunDetail', ({ runId }) => Promise.resolve(engine.get(runId)))
  transport.register('modeling.workflows.findRun', ({ sessionId, parentToolCallId }) => Promise.resolve(engine.find(sessionId, parentToolCallId)))
  transport.register('modeling.workflows.resolveHitl', decision => engine.resolveHitl(decision))
  transport.register('modeling.workflows.retryBatchItem', request => engine.retryBatchItem(request))
  transport.register('modeling.workflows.cancelRun', ({ runId }) => engine.cancel(runId))

  transport.registerSse('/api/modeling/stream/resource', (request, emit, signal) => {
    const parsed = parseModelingResourceUri(new URL(request.url).searchParams.get('address') ?? '')
    const id = runIdSchema.safeParse(parsed?.kind === 'workflow-run' ? parsed.runId : undefined)
    if (!id.success) {
      emit('failure', { ok: false, error: { code: MODELING_ERROR_CODES.INVALID_INPUT, message: 'Unsupported modeling resource', details: {} } })
      return Promise.resolve()
    }
    let previous: ReturnType<ModelingWorkflowEngine['get']> | undefined
    return stream(engine, signal, () => {
      let run
      try {
        run = engine.get(id.data)
      } catch (_error) {
        emit('failure', { ok: false, error: { code: MODELING_ERROR_CODES.NOT_FOUND, message: 'Workflow run not found', details: {} } })
        return
      }
      if (previous === run) return
      previous = run
      emit('snapshot', { ok: true, value: run })
    })
  })
  transport.registerSse('/api/modeling/stream/hitl', (request, emit, signal) => {
    const sessionId = new URL(request.url).searchParams.get('sessionId')
    if (sessionId === null || sessionId === '') {
      emit('failure', { ok: false, error: { code: MODELING_ERROR_CODES.INVALID_INPUT, message: 'Root Session is required', details: {} } })
      return Promise.resolve()
    }
    let previous: string | undefined
    return stream(engine, signal, () => {
      const pending = engine.pending(sessionId)
      const fingerprint = pending.map(entry => entry.request.gateId).join(',')
      if (fingerprint === previous) return
      previous = fingerprint
      emit('snapshot', { ok: true, value: pending })
    })
  })
}
