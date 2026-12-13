/** Installs the main page and only the sidebar launch points supported by Harness. */
import type { Context } from '@deepseek-ai/cordis'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
// Includes the panel icon contract.
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
// Includes the workspace menu, row and navigation contracts.
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type { ModelingClientTransport } from '@modeling/dsh-modeling-ui/client/transport'
import { ModelingWorkbenchPage } from './ModelingWorkbenchPage.tsx'
import { WorkbenchLauncherEntries, WorkbenchIcon, WorkbenchMenuEntry } from './WorkbenchLauncherEntries.tsx'
import { WorkbenchStore } from './workbench-store.ts'
import type { WorkbenchTarget } from './workbench-store.ts'

const panel = 'modeling.workbench' as MainPanelId

/** @param ctx - plugin scope. @param transport - authenticated client. @param signal - plugin lifetime. @returns document launcher. */
export function registerWorkbench(ctx: Context, transport: ModelingClientTransport, signal: AbortSignal) {
  const navigation = new WorkbenchStore()
  const launch = (target: WorkbenchTarget) => {
    navigation.set(target)
    ctx.layout.selectPanel(panel)
  }
  ctx.effect(() => ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main', key: panel, locale: 'modelingFiles',
    inject: () => ({ services: ctx, transport, signal, navigation }),
  }, ModelingWorkbenchPage)), 'modeling-workbench: main workspace')
  ctx.effect(() => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: panel, order: 100, label: () => ctx.locale.bind('modelingFiles')('wbTitle'),
  }, WorkbenchIcon)), 'modeling-workbench: sidebar navigation')
  ctx.effect(() => ctx.slots.inject('sidebar.workspaces.session.row.action', () => ctx.slots.register({
    name: 'sidebar.workspaces.session.row.action', id: 'modeling.open-workbench', locale: 'modelingFiles',
    inject: () => ({ launch }),
  }, WorkbenchLauncherEntries)), 'modeling-workbench: workspace row')
  ctx.effect(() => ctx.slots.inject('sidebar.workspaces.session.menu.item', () => ctx.slots.register({
    name: 'sidebar.workspaces.session.menu.item', id: 'modeling.open-workbench', locale: 'modelingFiles',
    inject: () => ({ launch }),
  }, WorkbenchMenuEntry)), 'modeling-workbench: workspace menu')
  ctx.effect(() => {
    const { panelInfo } = ctx.layout
    const unsubscribe = panelInfo.subscribe(() => {
      if (panelInfo.getSnapshot().activePanelId !== panel) navigation.set(null)
    })
    return () => {
      unsubscribe()
      if (panelInfo.getSnapshot().activePanelId === panel) ctx.layout.selectPanel(null)
    }
  }, 'modeling-workbench: navigation lifetime')
  return launch
}
