// @vitest-environment jsdom
/** Verifies the native files Slot and its plugin-owned resource lifetime. */
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@antv/x6', () => ({ Graph: { unregisterNode: vi.fn() } }))
vi.mock('@antv/x6-react-shape', () => ({ register: vi.fn(), shapeMaps: {} }))
vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({ Button: 'button' }))

import { register as registerShape } from '@antv/x6-react-shape'
import { Graph } from '@antv/x6'
import { apply } from '../src/client/index.ts'

describe('Files action lifecycle', () => {
  it('releases the toolbar slot, renderer, dictionaries, stylesheet and pending requests on unload', async () => {
    const ctx = new Context()
    const unregister = vi.fn()
    const uninject = vi.fn()
    const untranslate = vi.fn()
    const unregisterTab = vi.fn()
    const registerTab = vi.fn(() => unregisterTab)
    const register = vi.fn<(options: { readonly name: string; inject: () => { readonly pluginSignal: AbortSignal } }) => () => void>()
      .mockReturnValue(unregister)
    const inject = vi.fn((_name: string, install: () => () => void) => {
      const dispose = install()
      return () => {
        dispose()
        uninject()
      }
    })
    ctx.reflect.provide('slots', { inject, register })
    ctx.reflect.provide('locale', { register: () => untranslate })
    ctx.reflect.provide('connection', { rpc: {} })
    ctx.reflect.provide('sidebarRightTabs', { register: registerTab })
    const removePreview = vi.fn()
    const registerPreview = vi.fn(() => removePreview)
    ctx.reflect.provide('documentPreviews', { register: registerPreview })
    const style = 'style[data-plugin="@modeling/dsh-modeling-visualizers"]'

    for (let round = 0; round < 2; round++) {
      const plugin = ctx.plugin(apply)
      await plugin.await()
      expect(inject).toHaveBeenCalledWith('sidebar.right.tab.files.actions', expect.any(Function))
      const options = register.mock.calls[round * 6]?.[0]
      expect(options?.name).toBe('sidebar.right.tab.files.actions')
      const signal = options?.inject().pluginSignal
      expect(signal?.aborted).toBe(false)
      expect(registerTab).toHaveBeenCalledWith(expect.objectContaining({ patterns: ['dsh-resource://modeling/workflow-run/**'] }))
      expect(registerTab).toHaveBeenCalledWith(expect.objectContaining({ patterns: ['dsh-resource://modeling/diff/**'] }))
      expect(registerShape).toHaveBeenCalledTimes(19 * (round + 1))
      expect(registerShape).toHaveBeenCalledWith(expect.objectContaining({ shape: 'state-node', effect: ['data', 'size'] }))
      expect(registerPreview).toHaveBeenCalledWith(expect.objectContaining({ id: '@modeling/preview-dsl', extensions: ['dsl'] }))
      expect(document.querySelectorAll(style)).toHaveLength(2)
      expect(document.querySelectorAll(style + '[data-plugin-css="dsl-nodes"]')).toHaveLength(1)
      await plugin.dispose()
      expect(signal?.aborted).toBe(true)
      expect(unregister).toHaveBeenCalledTimes(6 * (round + 1))
      expect(uninject).toHaveBeenCalledTimes(6 * (round + 1))
      expect(unregisterTab).toHaveBeenCalledTimes(2 * (round + 1))
      expect(Graph.unregisterNode).toHaveBeenCalledTimes(19 * (round + 1))
      expect(removePreview).toHaveBeenCalledTimes(round + 1)
      expect(untranslate).toHaveBeenCalledTimes(round + 1)
      expect(document.querySelectorAll(style)).toHaveLength(0)
    }
  })
})
