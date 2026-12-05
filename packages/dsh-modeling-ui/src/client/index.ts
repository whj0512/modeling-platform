/** Registers the modeling Client dictionaries, navigation and scoped styles. */
import type { Context } from '@deepseek-ai/cordis'
// Connection exposes its Client face separately from the Host context.
import type { ConnectionHandle } from '@deepseek-ai/dsh-client-connection/client'
// Adds the locale service and translator to the Client context.
import type {} from '@deepseek-ai/dsh-client-locale/client'
// Adds the runtime slot registry to the Client context.
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
// Adds the sidebar panel list contract to the slot registry.
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'

import { en, zh } from './locales.ts'
import { registerSkillAssetCenter } from './skills/index.ts'
import css from './style.css?inline'
import { registerScenarioTemplates } from './templates/index.ts'
import themeCss from './theme.css?inline'
import { ModelingClientTransport } from './transport/client.ts'
import { registerWorkflowUi } from './workflow-ui.tsx'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Message keys owned by the modeling UI. */
    modeling: keyof typeof en
  }
}

/** Services required on the Client before mounting. */
export const inject = ['slots', 'layout', 'locale', 'connection', 'sessions', 'inputTriggers', 'resources', 'sidebarRight']

/**
 * Installs the Skill asset center and scenario composer extensions.
 * @param ctx - Harness Client context.
 */
export function apply(ctx: Context): void {
  const transport = new ModelingClientTransport(ctx.get('connection') as ConnectionHandle)
  ctx.effect(() => ctx.locale.register('modeling', { en, zh }), 'modeling-ui: dictionaries')
  ctx.effect(() => {
    const style = document.createElement('style')
    style.dataset.plugin = '@modeling/dsh-modeling-ui'
    style.textContent = `${themeCss}\n${css}`
    document.head.append(style)
    return () => { style.remove() }
  }, 'modeling-ui: styles')
  registerSkillAssetCenter(ctx, transport)
  registerScenarioTemplates(ctx, transport)
  registerWorkflowUi(ctx, transport)
}
