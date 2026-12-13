/** Single modeling resource provider shared by the workflow cards and workspace views. */
import { MODELING_ERROR_CODES, parseModelingResourceUri } from '@modeling/dsh-modeling-protocol'
import type { ModelingResourcePayload, Result } from '@modeling/dsh-modeling-protocol'
import type { ModelingClientTransport } from './transport/client.ts'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface ResourceProtocolMap {
    /** Shared workflow and workspace snapshots. */
    modeling: ModelingResourcePayload
  }
}

function resourceFailure(message: string) {
  return { ok: false, error: Object.assign(new Error(message), {
    code: 'gateway/internal', details: {}, isDSHRemoteError: true,
  } as const) } as const
}

/**
 * Streams only frames belonging to the requested project or workflow.
 * @param transport - authenticated stream transport.
 * @param address - stable modeling URI.
 * @param signal - last subscriber or plugin lifetime.
 * @returns live snapshots and recoverable failure frames.
 */
export async function* modelingResource(transport: ModelingClientTransport, address: string, signal: AbortSignal) {
  const resource = parseModelingResourceUri(address)
  if (!resource || resource.kind === 'rtm') {
    yield resourceFailure('Unsupported modeling resource')
    return
  }
  if (signal.aborted) return
  let frame: Result<ModelingResourcePayload> | undefined
  const state = { done: false }
  let wake = () => {}
  const control = new AbortController()
  const lifetime = AbortSignal.any([signal, control.signal])
  const finish = () => { wake() }
  lifetime.addEventListener('abort', finish, { once: true })
  const publish = (next: Result<ModelingResourcePayload>) => {
    frame = next
    wake()
  }
  const task = transport.subscribeSse('/api/modeling/stream/resource', (input) => {
    if (!input.ok) {
      publish(input)
      return
    }
    const { value } = input
    if (resource.kind === 'workflow-run'
      ? 'runId' in value && value.runId === resource.runId
      : resource.kind === 'diff'
        ? 'comparison' in value && value.projectId === resource.projectId && value.mode === resource.mode
          && value.left === resource.left && value.right === resource.right
        : 'features' in value && value.projectId === resource.projectId
        && (resource.kind === 'graph' ? 'syncStatus' in value : 'graphdbSyncStatus' in value)) publish(input)
  }, {
    signal: lifetime, query: new URLSearchParams({ address }),
    onDisconnect() {
      publish({ ok: false, error: { code: MODELING_ERROR_CODES.INTERNAL, message: 'Modeling stream disconnected', details: {} } })
    },
  }).catch((error: unknown) => {
    if (!lifetime.aborted) publish({ ok: false, error: {
      code: MODELING_ERROR_CODES.INTERNAL, message: error instanceof Error ? error.message : String(error), details: {},
    } })
  }).finally(() => { state.done = true; wake() })
  try {
    const active = () => !lifetime.aborted && (!state.done || frame !== undefined)
    while (active()) {
      if (frame === undefined) await new Promise<void>((resolve) => { wake = resolve })
      if (frame === undefined || lifetime.aborted) continue
      const current = frame
      frame = undefined
      yield current.ok ? current : resourceFailure(current.error.message)
    }
  } finally {
    lifetime.removeEventListener('abort', finish)
    control.abort()
    await task
  }
}
