/** Installs the only navigation entry and main panel for Skill assets. */
import type { Context } from '@deepseek-ai/cordis'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'

import type { ModelingClientTransport } from '../transport/client.ts'
import { SkillAssetCenterPage } from './SkillAssetCenterPage.tsx'
import { SkillAssetIcon } from './SkillAssetIcon.tsx'

const panelId = 'modeling.skills' as MainPanelId

/**
 * Adds the Skill center to the Harness sidebar and main slots.
 * @param ctx - Client plugin context.
 * @param transport - shared authenticated transport.
 */
export function registerSkillAssetCenter(ctx: Context, transport: ModelingClientTransport): void {
  const lifetime = new AbortController()
  ctx.effect(() => ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main', key: panelId, locale: 'modeling',
    inject: () => ({ transport, pluginSignal: lifetime.signal }),
  }, SkillAssetCenterPage)), 'modeling-skills: main panel')
  ctx.effect(() => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: panelId, order: 110,
    label: () => ctx.locale.bind('modeling')('panel'),
  }, SkillAssetIcon)), 'modeling-skills: sidebar navigation')
  ctx.effect(() => () => {
    lifetime.abort()
    if (ctx.layout.panelInfo.getSnapshot().activePanelId === panelId) ctx.layout.selectPanel(null)
  }, 'modeling-skills: panel lifecycle')
}
