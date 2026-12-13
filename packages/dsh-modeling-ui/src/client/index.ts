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

import { ModelingSettingsSection } from './settings/ModelingSettingsSection.tsx'
import settingsCss from './settings/settings.css?inline'
import { en, zh } from './locales.ts'
import { registerSkillAssetCenter } from './skills/index.ts'
import css from './style.css?inline'
import { registerScenarioTemplates } from './templates/index.ts'
import themeCss from './theme.css?inline'
import { ModelingClientTransport } from './transport/client.ts'
import { registerWorkflowUi } from './workflow-ui.tsx'
import { registerWorkflowStudio } from './workflows/index.ts'
import studioCss from './workflows/studio.css?inline'
import flowCss from '@xyflow/react/dist/style.css?inline'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Message keys owned by the modeling UI. */
    modeling: keyof typeof en
  }
}

export type { SessionUiStore } from './store/session-ui.ts'
export { registerScenarioTemplates } from './templates/index.ts'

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
    style.textContent = `${settingsCss}\n${themeCss}\n${css}\n@scope (.modeling-studio-canvas) { ${flowCss} }\n${studioCss}`
    document.head.append(style)
    return () => { style.remove() }
  }, 'modeling-ui: styles')
  registerSkillAssetCenter(ctx, transport)
  registerScenarioTemplates(ctx, transport)
  registerWorkflowUi(ctx, transport)
  registerWorkflowStudio(ctx, transport)
  ctx.effect(() => ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section', id: 'modeling.settings', locale: 'modeling', order: 120,
    label: () => ctx.locale.bind('modeling')('settingsTitle'), inject: () => ({ transport }),
  }, ModelingSettingsSection)), 'modeling-ui: project settings')
}
