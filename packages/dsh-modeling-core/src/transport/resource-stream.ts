/** Dispatches the exact modeling resource endpoint without changing workflow replay frames. */
import { modelingFailureSchema, parseModelingResourceUri } from '@modeling/dsh-modeling-protocol'
import type { ModelingResourcePayload, RunId } from '@modeling/dsh-modeling-protocol'
import type { ModelingArtifactAggregator } from '../artifacts/aggregator-service.ts'
import { projectError } from '../projects/path-safety.ts'
import type { ModelingWorkflowEngine } from '../workflows/workflow-engine.ts'
import type { ModelingHostTransport } from './rpc-bridge.ts'

async function workflowStream(
  engine: Pick<ModelingWorkflowEngine, 'get' | 'subscribe'>,
  runId: RunId,
  publish: (value: ModelingResourcePayload) => void,
  signal: AbortSignal,
) {
  if (signal.aborted) return
  const initial = engine.get(runId)
  await new Promise<void>((resolve) => {
    let previous = initial
    const unsubscribe = engine.subscribe(() => {
      const current = engine.get(runId)
      if (current === previous) return
      previous = current
      publish(current)
    })
    const stop = () => { unsubscribe(); resolve() }
    signal.addEventListener('abort', stop, { once: true })
    publish(initial)
  })
}

/**
 * Registers workbench snapshots, GraphDB availability, Diff, and unified resource streaming.
 * @param transport - exact authenticated route owner.
 * @param artifacts - workspace read models.
 * @param engine - existing workflow replay source.
 */
export function registerArtifactRoutes(
  transport: ModelingHostTransport, artifacts: ModelingArtifactAggregator, engine: Pick<ModelingWorkflowEngine, 'get' | 'subscribe'>,
): void {
  transport.register('modeling.artifacts.getWorkbenchSnapshot', ({ projectId }, { signal }) => artifacts.workbench(projectId, signal))
  transport.register('modeling.artifacts.getProjectGraphSnapshot', ({ projectId }, { signal }) => artifacts.graphSnapshot(projectId, signal))
  transport.register('modeling.artifacts.getDiffSnapshot', (request, { signal }) => artifacts.diff(request, signal))

  const open = async (uri: string, publish: (value: ModelingResourcePayload) => void, signal: AbortSignal) => {
    const address = parseModelingResourceUri(uri)
    if (address === undefined || address.kind === 'rtm') throw projectError('INVALID_INPUT', 'Unsupported modeling resource')
    if (address.kind === 'workflow-run') await workflowStream(engine, address.runId, publish, signal)
    else await artifacts.stream(address, publish, signal)
  }
  transport.registerResourceBatch(open)
  transport.registerSse('/api/modeling/stream/resource', async (request, emit, signal) => {
    const uri = new URL(request.url).searchParams.get('address') ?? ''
    try {
      await open(uri, (value) => { emit('snapshot', { ok: true, value }) }, signal)
    } catch (error) {
      if (signal.aborted) return
      const known = modelingFailureSchema.unwrap().strip().safeParse(error)
      if (!known.success) throw error
      emit('failure', { ok: false, error: known.data })
    }
  })
}
