// @vitest-environment jsdom
/** Verifies the native files Slot and its plugin-owned resource lifetime. */
import { Context } from '@deepseek-ai/cordis'
import type { SidebarRightTabDefinition } from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import { buildModelingResourceUri, projectIdSchema } from '@modeling/dsh-modeling-protocol'
import { cleanup, render, screen } from '@testing-library/react'
import { createElement } from 'react'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@antv/x6', () => ({ Graph: { unregisterNode: vi.fn() } }))
vi.mock('@antv/x6-react-shape', () => ({ register: vi.fn(), shapeMaps: {} }))
vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({ Button: 'button' }))

import { register as registerShape } from '@antv/x6-react-shape'
import { Graph } from '@antv/x6'
import { ModelingClientTransport } from '@modeling/dsh-modeling-ui/client/transport'
import { FilesActionsEntry } from '../src/client/extensions/FilesActionsEntry.tsx'
import { apply } from '../src/client/index.ts'
import { en } from '../src/client/locales.ts'

describe('INV-10 files and right sidebar', () => {
  it('shows only version history and baseline import in the file toolbar', () => {
    const call = vi.fn()
    const copy = new Map(Object.entries(en))
    const sessionId = 'session' as Parameters<typeof FilesActionsEntry>[0]['sessionId']
    render(createElement(FilesActionsEntry, {
      absolutePath: 'E:/workspace', sessionId, pluginSignal: new AbortController().signal,
      transport: new ModelingClientTransport({ rpc: { call } }), t: key => copy.get(key) ?? key,
    }))
    try {
      expect(screen.getAllByRole('button').map(button => button.textContent)).toEqual([en.history, en.import])
      expect(call).not.toHaveBeenCalled()
    } finally {
      cleanup()
    }
  })

  it('releases the toolbar slot, renderer, dictionaries, stylesheet and pending requests on unload', async () => {
    const ctx = new Context()
    const unregister = vi.fn()
    const uninject = vi.fn()
    const untranslate = vi.fn()
    const unregisterTab = vi.fn()
    const registerTab = vi.fn((_definition: SidebarRightTabDefinition) => unregisterTab)
    const register = vi.fn<(options: { readonly name: string; inject: () => { readonly pluginSignal: AbortSignal } }) => () => void>()
      .mockReturnValue(unregister)
    const inject = vi.fn((_name: string, install: () => () => void) => {
      const dispose = install()
      return () => {
        dispose()
        uninject()
      }
    })
    const unsubscribe = vi.fn()
    ctx.reflect.provide('layout', { panelInfo: { subscribe: () => unsubscribe, getSnapshot: () => ({ activePanelId: null }) } })
    ctx.reflect.provide('slots', { inject, register })
    ctx.reflect.provide('locale', { register: () => untranslate })
    ctx.reflect.provide('connection', { rpc: {} })
    ctx.reflect.provide('sidebarRightTabs', { register: registerTab })
    const removePreview = vi.fn()
    const registerPreview = vi.fn(() => removePreview)
    ctx.reflect.provide('documentPreviews', { register: registerPreview })
    const style = 'style[data-plugin="@modeling/dsh-modeling-visualizers"]'
    const graph = buildModelingResourceUri({ kind: 'graph', projectId: projectIdSchema.parse('project-1') })

    for (let round = 0; round < 2; round++) {
      const plugin = ctx.plugin(apply)
      await plugin.await()
      expect(inject).toHaveBeenCalledWith('sidebar.right.tab.files.actions', expect.any(Function))
      const registrations = register.mock.calls.slice(round * 12).map(([entry]) => entry.name)
      expect(registrations).toContain('main')
      expect(registrations).toContain('sidebar.panellist')
      expect(registrations).toContain('sidebar.workspaces.session.row.action')
      expect(registrations).toContain('sidebar.workspaces.session.menu.item')
      expect(registrations).toContain('deliverables.file.actions')
      expect(registrations).toContain('sidebar.right.tab.document.actions')
      const options = register.mock.calls[round * 12]?.[0]
      expect(options?.name).toBe('sidebar.right.tab.files.actions')
      const signal = options?.inject().pluginSignal
      expect(signal?.aborted).toBe(false)
      expect(registerTab).toHaveBeenCalledWith(expect.objectContaining({ patterns: ['dsh-resource://modeling/workflow-run/**'] }))
      expect(registerTab).toHaveBeenCalledWith(expect.objectContaining({ patterns: ['dsh-resource://modeling/diff/**'] }))
      const tabs = registerTab.mock.calls.slice(round * 2).map(([definition]) => definition)
      expect(tabs.map(({ id }) => id)).toEqual(['@modeling/tab-workflow-run', '@modeling/tab-diff'])
      expect(tabs.map(({ canOpen }) => canOpen?.(graph))).toEqual([false, false])
      expect(registerShape).toHaveBeenCalledTimes(19 * (round + 1))
      expect(registerShape).toHaveBeenCalledWith(expect.objectContaining({ shape: 'state-node', effect: ['data', 'size'] }))
      expect(registerPreview).toHaveBeenCalledWith(expect.objectContaining({ id: '@modeling/preview-dsl', extensions: ['dsl'], loading: 'text-pages' }))
      expect(document.querySelectorAll(style)).toHaveLength(2)
      expect(document.querySelectorAll(style + '[data-plugin-css="dsl-nodes"]')).toHaveLength(1)
      await plugin.dispose()
      expect(signal?.aborted).toBe(true)
      expect(unsubscribe).toHaveBeenCalledTimes(round + 1)
      expect(unregister).toHaveBeenCalledTimes(12 * (round + 1))
      expect(uninject).toHaveBeenCalledTimes(12 * (round + 1))
      expect(unregisterTab).toHaveBeenCalledTimes(2 * (round + 1))
      expect(Graph.unregisterNode).toHaveBeenCalledTimes(19 * (round + 1))
      expect(removePreview).toHaveBeenCalledTimes(round + 1)
      expect(untranslate).toHaveBeenCalledTimes(round + 1)
      expect(document.querySelectorAll(style)).toHaveLength(0)
    }
  })
})
