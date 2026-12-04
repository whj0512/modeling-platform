/** Registers the modeling smoke page, navigation entry, localization and scoped styles. */
import type { Context } from '@deepseek-ai/cordis'
// Connection exposes its Client face separately from the Host context.
import type { ConnectionHandle } from '@deepseek-ai/dsh-client-connection/client'
// Adds the locale service and translator to the Client context.
import type {} from '@deepseek-ai/dsh-client-locale/client'
// Adds the runtime slot registry to the Client context.
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
// Adds the sidebar panel list contract to the slot registry.
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'

import { en, zh } from './locales.ts'
import { SmokeIcon } from './SmokeIcon.tsx'
import { SmokePanel } from './SmokePanel.tsx'
import css from './style.css?inline'
import { ModelingClientTransport } from './transport/client.ts'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Message keys owned by the modeling UI. */
    modeling: keyof typeof en
  }
}

const panelId = 'modeling.smoke' as MainPanelId

/** Services required on the Client before mounting. */
export const inject = ['slots', 'layout', 'locale', 'connection']

/**
 * Installs the Phase 0 smoke navigation and clears active work on unload.
 * @param ctx - Harness Client context.
 */
export function apply(ctx: Context): void {
  const transport = new ModelingClientTransport(ctx.get('connection') as ConnectionHandle)
  const lifetime = new AbortController()
  ctx.effect(() => ctx.locale.register('modeling', { en, zh }), 'modeling-ui: dictionaries')
  ctx.effect(() => {
    const style = document.createElement('style')
    style.dataset.plugin = '@modeling/dsh-modeling-ui'
    style.textContent = css
    document.head.append(style)
    return () => { style.remove() }
  }, 'modeling-ui: styles')
  ctx.effect(() => ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: panelId,
    locale: 'modeling',
    inject: () => ({
      transport,
      pluginSignal: lifetime.signal,
      back: () => { ctx.layout.selectPanel(null) },
    }),
  }, SmokePanel)), 'modeling-ui: smoke page')
  ctx.effect(() => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist',
    id: panelId,
    label: () => ctx.locale.bind('modeling')('panel'),
    locale: 'modeling',
  }, SmokeIcon)), 'modeling-ui: smoke navigation')
  ctx.effect(() => () => {
    lifetime.abort()
    if (ctx.layout.panelInfo.getSnapshot().activePanelId === panelId) ctx.layout.selectPanel(null)
  }, 'modeling-ui: panel lifecycle')
}
