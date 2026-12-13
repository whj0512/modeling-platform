/** Registers workspace file actions, DSL previews and history, and workflow topology tabs. */
import type { Context } from '@deepseek-ai/cordis'
import type { ConnectionHandle } from '@deepseek-ai/dsh-client-connection/client'
// Adds client locale and native slot registry services to Cordis.
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
// Adds the standard Session identifier for session-scoped slots.
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
// Adds the native files toolbar Slot and its owner props.
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-files/client'
// Adds native resource tab registration and runtime tab props.
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import { parseModelingResourceUri } from '@modeling/dsh-modeling-protocol'
import { ModelingClientTransport } from '@modeling/dsh-modeling-ui/client/transport'

import { registerWorkbench } from './workbench/index.ts'
import workbenchCss from './workbench/workbench.css?inline'
import { SnapshotDiffTab } from './tabs/SnapshotDiffTab.tsx'
import { DeliverableOpenAction } from './extensions/DeliverableOpenAction.tsx'
import { registerVisualizers } from './extensions/ExtensionPreview.tsx'
import { DslPreviewEntry } from './dsl/DslPreviewEntry.tsx'
import { DslToolbarActions, ToolbarTargets } from './dsl/DslToolbarActions.tsx'
import { registerNodes } from './dsl/flow/react-node-registry.ts'
import editorCss from './dsl/dsl-editor.css?inline'
import nodeCss from './dsl/flow/nodes/dsl-nodes.css?inline'
import { FilesActionsEntry } from './extensions/FilesActionsEntry.tsx'
import graphCss from './graph-g6/graph-g6.css?inline'
import { en, zh } from './locales.ts'
import css from './style.css?inline'
import { WorkflowRunTopoTab, WorkflowRunTopoTitle } from './tabs/WorkflowRunTopoTab.tsx'

export type { ModelingVisualizerProps, ModelingVisualizerSpec } from './registry.ts'
export { ModelingVisualizerRegistry } from './registry.ts'
export { GraphdbRelationshipPanel, WorkbenchGraph } from './graph-g6/index.ts'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Message keys for modeling file-tree actions. */
    modelingFiles: keyof typeof en
  }
}

/** Required client services resolved via the native Cordis runtime. */
export const inject = ['slots', 'locale', 'connection', 'sidebarRightTabs', 'documentPreviews', 'layout', 'sessions', 'resources', 'uiWorkspace', 'sidebarRight', 'modelingSessionUi']
const workflowRunTab = '@modeling/tab-workflow-run'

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
    style.textContent = css + '\n' + editorCss + '\n' + graphCss + '\n' + workbenchCss
    document.head.append(style)
    return () => { style.remove() }
  }, 'modeling-visualizers: styles')
  ctx.effect(() => ctx.slots.inject('sidebar.right.tab.files.actions', () => ctx.slots.register({
    name: 'sidebar.right.tab.files.actions',
    id: 'modeling.files-quick-views',
    locale: 'modelingFiles',
    inject: () => ({ transport, pluginSignal: lifetime.signal, openDiff: (uri: string) => { ctx.sidebarRight.openResource(uri) } }),
  }, FilesActionsEntry)), 'modeling-visualizers: workspace file actions')
  ctx.effect(() => ctx.sidebarRightTabs.register({
    id: workflowRunTab, kind: workflowRunTab, patterns: ['dsh-resource://modeling/workflow-run/**'],
    canOpen: address => parseModelingResourceUri(address)?.kind === 'workflow-run',
    title: () => ctx.locale.bind('modelingFiles')('topoTitle'),
  }), 'modeling-visualizers: workflow run tab type')
  ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab', key: workflowRunTab, locale: 'modelingFiles', inject: () => ({ transport }),
  }, WorkflowRunTopoTab)), 'modeling-visualizers: workflow run tab body')
  ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab.title', key: workflowRunTab, locale: 'modelingFiles',
  }, WorkflowRunTopoTitle)), 'modeling-visualizers: workflow run tab title')
  const targets = new ToolbarTargets()
  const preview = '@modeling/preview-dsl'
  const diff = '@modeling/tab-diff'
  ctx.effect(() => registerNodes(), 'modeling-visualizers: X6 shapes')
  ctx.effect(() => {
    const style = document.createElement('style')
    style.dataset.plugin = '@modeling/dsh-modeling-visualizers'
    style.dataset.pluginCss = 'dsl-nodes'
    style.textContent = nodeCss
    document.head.append(style)
    return () => { style.remove() }
  }, 'modeling-visualizers: scoped DSL nodes')
  ctx.effect(() => ctx.documentPreviews.register({
    id: preview, extensions: ['dsl'], priority: 'extension', loading: 'text-pages',
    title: () => ctx.locale.bind('modelingFiles')('dslText'),
  }), 'modeling-visualizers: DSL metadata')
  ctx.effect(() => ctx.slots.inject('sidebar.right.tab.document', () => ctx.slots.register({
    name: 'sidebar.right.tab.document', key: preview, locale: 'modelingFiles',
    inject: () => ({ transport, targets, pluginSignal: lifetime.signal }),
  }, DslPreviewEntry)), 'modeling-visualizers: DSL preview')
  ctx.effect(() => ctx.slots.inject('sidebar.right.tab.document.action', () => ctx.slots.register({
    name: 'sidebar.right.tab.document.action', key: preview, inject: () => ({ targets }),
  }, DslToolbarActions)), 'modeling-visualizers: DSL toolbar')
  ctx.effect(() => ctx.sidebarRightTabs.register({
    id: diff, kind: diff, patterns: ['dsh-resource://modeling/diff/**'],
    canOpen: (address) => {
      const resource = parseModelingResourceUri(address)
      return resource?.kind === 'diff'
    },
    title: () => ctx.locale.bind('modelingFiles')('dslDiff'),
  }), 'modeling-visualizers: DSL history resource')
  ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab', key: diff, locale: 'modelingFiles', inject: () => ({ services: ctx }),
  }, SnapshotDiffTab)), 'modeling-visualizers: DSL comparison')
  registerVisualizers(ctx)
  const launch = registerWorkbench(ctx, transport, lifetime.signal)
  const injectFile = () => ({ launch, sessions: ctx.sessions })
  ctx.effect(() => ctx.slots.inject('deliverables.file.actions', () => ctx.slots.register({
    name: 'deliverables.file.actions', id: 'modeling.deliverable-open-vis', locale: 'modelingFiles', inject: injectFile,
  }, DeliverableOpenAction)), 'modeling-workbench: delivered DSL')
  ctx.effect(() => ctx.slots.inject('sidebar.right.tab.document.actions', () => ctx.slots.register({
    name: 'sidebar.right.tab.document.actions', id: 'modeling.document-open-vis', locale: 'modelingFiles', inject: injectFile,
  }, DeliverableOpenAction)), 'modeling-workbench: document DSL')
  ctx.effect(() => () => { lifetime.abort() }, 'modeling-visualizers: cancel workspace requests')
}
