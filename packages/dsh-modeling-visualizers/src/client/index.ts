/** Registers one Session-scoped file-tree action group and its removable client assets. */
import type { Context } from '@deepseek-ai/cordis'
import type { ConnectionHandle } from '@deepseek-ai/dsh-client-connection/client'
// Adds client locale and native slot registry services to Cordis.
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
// Adds the standard Session identifier for session-scoped slots.
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
// Adds the native files toolbar Slot and its owner props.
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-files/client'
import { ModelingClientTransport } from '@modeling/dsh-modeling-ui/client/transport'

import { FilesActionsEntry } from './extensions/FilesActionsEntry.tsx'
import { en, zh } from './locales.ts'
import css from './style.css?inline'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Message keys for modeling file-tree actions. */
    modelingFiles: keyof typeof en
  }
}

/** Required client services resolved via the native Cordis runtime. */
export const inject = ['slots', 'locale', 'connection']

/**
 * Adds version and baseline controls to the existing files tab.
 * @param ctx - Harness Client context.
 */
export function apply(ctx: Context): void {
  const transport = new ModelingClientTransport(ctx.get('connection') as ConnectionHandle)
  const lifetime = new AbortController()
  ctx.effect(() => ctx.locale.register('modelingFiles', { en, zh }), 'modeling-visualizers: dictionaries')
  ctx.effect(() => {
    const style = document.createElement('style')
    style.dataset.plugin = '@modeling/dsh-modeling-visualizers'
    style.textContent = css
    document.head.append(style)
    return () => { style.remove() }
  }, 'modeling-visualizers: styles')
  ctx.effect(() => ctx.slots.inject('sidebar.right.tab.files.actions', () => ctx.slots.register({
    name: 'sidebar.right.tab.files.actions',
    id: 'modeling.files-quick-views',
    locale: 'modelingFiles',
    inject: () => ({ transport, pluginSignal: lifetime.signal }),
  }, FilesActionsEntry)), 'modeling-visualizers: workspace file actions')
  ctx.effect(() => () => { lifetime.abort() }, 'modeling-visualizers: cancel workspace requests')
}
