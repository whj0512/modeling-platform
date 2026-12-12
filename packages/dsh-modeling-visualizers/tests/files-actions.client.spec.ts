// @vitest-environment jsdom
/** Verifies the native files Slot and its plugin-owned resource lifetime. */
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'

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
    const style = 'style[data-plugin="@modeling/dsh-modeling-visualizers"]'

    for (let round = 0; round < 2; round++) {
      const plugin = ctx.plugin(apply)
      await plugin.await()
      expect(inject).toHaveBeenCalledWith('sidebar.right.tab.files.actions', expect.any(Function))
      const options = register.mock.calls[round * 3]?.[0]
      expect(options?.name).toBe('sidebar.right.tab.files.actions')
      const signal = options?.inject().pluginSignal
      expect(signal?.aborted).toBe(false)
      expect(registerTab).toHaveBeenLastCalledWith(expect.objectContaining({ patterns: ['dsh-resource://modeling/workflow-run/**'] }))
      expect(document.querySelectorAll(style)).toHaveLength(1)
      await plugin.dispose()
      expect(signal?.aborted).toBe(true)
      expect(unregister).toHaveBeenCalledTimes(3 * (round + 1))
      expect(uninject).toHaveBeenCalledTimes(3 * (round + 1))
      expect(unregisterTab).toHaveBeenCalledTimes(round + 1)
      expect(untranslate).toHaveBeenCalledTimes(round + 1)
      expect(document.querySelectorAll(style)).toHaveLength(0)
    }
  })
})
