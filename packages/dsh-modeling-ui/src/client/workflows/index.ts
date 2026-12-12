/** Installs the workflow directory and main canvas with effect-owned registrations. */
import type { Context } from '@deepseek-ai/cordis'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'

import { WorkflowIcon } from '../skills/SkillIcons.tsx'
import type { ModelingClientTransport } from '../transport/client.ts'
import { WorkflowStudioPage } from './WorkflowStudioPage.tsx'

const panelId = 'modeling.workflows' as MainPanelId

/** @param ctx - Harness Client context. @param transport - shared modeling transport. */
export function registerWorkflowStudio(ctx: Context, transport: ModelingClientTransport): void {
  const lifetime = new AbortController()
  ctx.effect(() => ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main', key: panelId, locale: 'modeling', inject: () => ({ transport, pluginSignal: lifetime.signal }),
  }, WorkflowStudioPage)), 'modeling-studio: main panel')
  ctx.effect(() => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: panelId, order: 111, label: () => ctx.locale.bind('modeling')('studio'),
  }, WorkflowIcon)), 'modeling-studio: sidebar navigation')
  ctx.effect(() => () => {
    lifetime.abort()
    if (ctx.layout.panelInfo.getSnapshot().activePanelId === panelId) ctx.layout.selectPanel(null)
  }, 'modeling-studio: panel lifecycle')
}
