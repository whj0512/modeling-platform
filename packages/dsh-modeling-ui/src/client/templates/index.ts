/** Registers the native slash source and the Session-owned template composer dock. */
import type { Context } from '@deepseek-ai/cordis'
// Adds the Client Session catalog and scoped composer address to Cordis.
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
// Adds the native slash trigger registry to Cordis.
import type {} from '@deepseek-ai/dsh-client-ui-input-trigger/client'

import { createElement } from 'react'
import type { ReactNode } from 'react'
import { ProjectSettings } from '../settings/ProjectSettings.tsx'
import { SessionUiStore } from '../store/session-ui.ts'
import type { ModelingClientTransport } from '../transport/client.ts'
import { ScenarioSlotBar } from './ScenarioSlotBar.tsx'
import { templateTitle } from './template-copy.ts'
import { createScenarioTriggerSource } from './trigger-source.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Shared Session drafts and workspace settings for the modeling clients. */
    modelingSessionUi: {
      readonly store: Pick<SessionUiStore, 'stage' | 'prefillTemplateSlot'>
      readonly settings: (workspaceRoot: string) => ReactNode
    }
  }
}

/**
 * Installs the modeling scenario UI and its disposable Session draft store.
 * @param ctx - Harness Client plugin scope.
 * @param transport - modeling transport.
 */
export function registerScenarioTemplates(ctx: Context, transport: ModelingClientTransport): void {
  const sessions = ctx.sessions
  const store = new SessionUiStore(id => sessions.scope(id))
  const lifetime = new AbortController()
  ctx.effect(() => ctx.provide('modelingSessionUi', {
    store,
    settings: (workspaceRoot: string) => createElement(ProjectSettings, {
      workspaceRoot, transport, t: ctx.locale.bind('modeling'), key: workspaceRoot,
    }),
  }), 'modeling-templates: shared Session actions')
  ctx.effect(() => async () => {
    lifetime.abort()
    await store.dispose()
  }, 'modeling-templates: draft lifecycle')
  const launch = createScenarioTriggerSource({
    async list(signal) {
      const result = await transport.call('modeling.templates.list', {}, AbortSignal.any([lifetime.signal, signal]))
      if (!result.ok) throw new Error(result.error.message)
      return result.value
    },
    label: template => templateTitle(template, ctx.locale.bind('modeling')),
    section: () => ctx.locale.bind('modeling')('scenarioSection'),
    select(pick, template) {
      const scope = sessions.scope(pick.session.sessionId)
      if (scope?.bail(scope, 'slash/input-consume-token', { guard: { kind: 'span', span: pick.span } }) !== true) return false
      store.openTemplateDraft(pick.session.sessionId, template)
      return true
    },
  })
  ctx.effect(() => ctx.inputTriggers.registerSource(launch), 'modeling-templates: slash trigger')
  ctx.effect(() => ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
    name: 'conversation.input.dock', id: 'modeling.scenario-slot-bar', locale: 'modeling',
    inject: addressedSessionId => ({ addressedSessionId, transport, store, sessionList: sessions.list, pluginSignal: lifetime.signal }),
  }, ScenarioSlotBar)), 'modeling-templates: composer dock')
}
