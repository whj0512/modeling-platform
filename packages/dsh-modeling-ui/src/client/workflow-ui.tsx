/** Registers workflow resource, transcript and temporary Root Session composer surfaces. */
import type { Context } from '@deepseek-ai/cordis'
// Adds the Client resource registry to Cordis.
import type {} from '@deepseek-ai/dsh-client-resources/client'
// Adds the right Sidebar controller to Cordis.
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import { fileAddressFor } from '@deepseek-ai/dsh-util-workspace-path'
import { MODELING_ERROR_CODES, parseModelingResourceUri } from '@modeling/dsh-modeling-protocol'
import type { ModelingResourcePayload, Result } from '@modeling/dsh-modeling-protocol'
import { useEffect } from 'react'

import { ModelingWorkflowToolView } from './chat/ModelingWorkflowToolView.tsx'
import { HitlComposerPanel } from './hitl/HitlComposerPanel.tsx'
import { SessionHitlStore } from './store/session-ui.ts'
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

async function* modelingResource(transport: ModelingClientTransport, address: string, signal: AbortSignal) {
  const resource = parseModelingResourceUri(address)
  if (resource?.kind !== 'workflow-run' && resource?.kind !== 'graph' && resource?.kind !== 'workbench') {
    yield resourceFailure('Unsupported modeling resource')
    return
  }
  let frame: Result<ModelingResourcePayload> | undefined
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
      : 'features' in value && value.projectId === resource.projectId
        && (resource.kind === 'graph' ? 'syncStatus' in value : 'graphdbSyncStatus' in value)) publish(input)
  }, {
    signal: lifetime, query: new URLSearchParams({ address }),
    onDisconnect() {
      publish({ ok: false, error: { code: MODELING_ERROR_CODES.INTERNAL, message: 'Modeling stream disconnected', details: {} } })
    },
  }).catch(() => { control.abort() })
  try {
    while (!lifetime.aborted) {
      if (frame === undefined) await new Promise<void>((resolve) => { wake = resolve })
      if (frame === undefined) continue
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

/**
 * Connects live workflow resources, transcript cards, and Root Session HITL.
 * @param ctx - plugin Client context.
 * @param transport - typed modeling HTTP adapter.
 */
export function registerWorkflowUi(ctx: Context, transport: ModelingClientTransport): void {
  const t = ctx.locale.bind('modeling')
  const store = new SessionHitlStore()
  const report = (error: unknown) => { ctx.logger.error(error) }
  ctx.effect(() => ctx.resources.register({
    protocol: 'modeling', open: (address, { signal }) => modelingResource(transport, address, signal),
  }), 'modeling-workflows: resource provider')
  ctx.effect(() => ctx.slots.inject('tool.call.toolview', () => ctx.slots.register({
    name: 'tool.call.toolview', key: 'modeling_run_workflow',
    inject: () => ({
      transport, t,
      openTopology: (address: string) => { ctx.sidebarRight.openResource(address) },
      openChild: (child: string, parent: string) => {
        const query = new URLSearchParams({ parent, mode: 'continuable' })
        ctx.sidebarRight.openResource(
          'dsh-resource://subagentchat/session/' + encodeURIComponent(child) + '?' + query.toString(),
          { kind: 'subagentchat', preferNewPane: true },
        )
      },
    }),
  }, ModelingWorkflowToolView)), 'modeling-workflows: standard transcript card')
  ctx.effect(() => ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
    name: 'conversation.input.dock', id: 'modeling.workflow-hitl',
    inject: sessionId => ({ sessionId }),
  }, function HitlSubscription({ sessionId }) {
    useEffect(() => {
      const scope = ctx.sessions.scope(sessionId)
      if (scope === undefined) return undefined
      const controller = new AbortController()
      let chain: (() => Promise<void>) | undefined
      const install = () => {
        const pending = store.get(sessionId)
        if (chain !== undefined) {
          void chain().catch(report)
          chain = undefined
        }
        if (pending === undefined) return
        chain = scope.effect(() => ctx.slots.register({
          name: 'conversation.composer', priority: -20,
          select: owner => owner.sessionId === sessionId && owner.pendingInteraction === undefined ? pending : null,
          inject: () => ({
            transport, t, inspectPath: (path: string) => {
              const workspace = ctx.sessions.list.getSnapshot().byId[sessionId]?.cwd
              ctx.sidebarRight.openResource(fileAddressFor(sessionId, workspace, path))
            },
          }),
        }, props => <HitlComposerPanel key={pending.request.gateId} {...props} />), 'modeling-workflows: pending Root Session composer')
      }
      const dispose = scope.effect(() => {
        void transport.subscribeSse('/api/modeling/stream/hitl', (frame) => {
          if (frame.ok && store.set(sessionId, frame.value[0])) install()
        }, { signal: controller.signal, query: new URLSearchParams({ sessionId }) }).catch(report)
        return async () => {
          controller.abort()
          store.set(sessionId, undefined)
          await chain?.()
        }
      }, 'modeling-workflows: Root Session decision stream')
      return () => { void dispose().catch(report) }
    }, [sessionId])
    return null
  })), 'modeling-workflows: composer subscription seat')
}
