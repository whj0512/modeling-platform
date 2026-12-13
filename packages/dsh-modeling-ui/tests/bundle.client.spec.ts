// @vitest-environment jsdom
/** Exercises lazy factory materialization and reversible Client plugin registration. */
import { Context } from '@deepseek-ai/cordis'
import type { ResourceProvider } from '@deepseek-ai/dsh-client-resources/client'
import * as jsxRuntime from 'react/jsx-runtime'
import * as react from 'react'
import * as reactClient from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'

// The Harness web shell seeds ui-primitives as a prebuilt platform singleton via PLATFORM_MODULES.
vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({}))

import { apply } from '../src/client/index.ts'

function mockClient() {
  const ctx = new Context()
  const registrations = new Set<string>()
  const dictionary = new Set<string>()
  const listeners = new Set<string>()
  const triggers = new Set<string>()
  const resources = new Set<string>()
  const providers = new Map<string, ResourceProvider<'modeling'>>()
  const selectPanel = vi.fn()
  const services = {
    connection: { rpc: {} },
    sessions: {},
    sidebarRight: {},
    resources: {
      register(provider: ResourceProvider<'modeling'>) {
        resources.add(provider.protocol)
        providers.set(provider.protocol, provider)
        return () => {
          providers.delete(provider.protocol)
          resources.delete(provider.protocol)
        }
      },
    },
    inputTriggers: {
      registerSource(source: { readonly name: string }) {
        triggers.add(source.name)
        return () => { triggers.delete(source.name) }
      },
    },
    layout: { selectPanel, panelInfo: { getSnapshot: () => ({ activePanelId: 'modeling.skills' }) } },
    locale: {
      bind: () => (key: string) => key,
      register(namespace: string) {
        dictionary.add(namespace)
        return () => { dictionary.delete(namespace) }
      },
    },
    slots: {
      inject(slot: string, install: () => () => void) {
        listeners.add(slot)
        const dispose = install()
        return () => {
          dispose()
          listeners.delete(slot)
        }
      },
      register(options: { readonly name: string }) {
        registrations.add(options.name)
        return () => { registrations.delete(options.name) }
      },
    },
  }
  for (const [key, value] of Object.entries(services)) ctx.reflect.provide(key, value)
  return { ctx, registrations, dictionary, listeners, triggers, resources, providers, selectPanel }
}

afterEach(() => { vi.unstubAllGlobals() })

describe('INV-10 modeling resource ownership', () => {
  it('streams only the requested graph snapshot and releases the subscription on abort', async () => {
    const { ctx, providers } = mockClient()
    const fiber = ctx.plugin(apply)
    const controller = new AbortController()
    const address = 'dsh-resource://modeling/graph/project-1'
    const value = {
      projectId: 'project-1', features: [], graphdbConfig: { repoUrl: 'http://localhost:7200', repoId: '图谱' },
      syncStatus: { status: 'never-synced' },
    }
    const cancel = vi.fn()
    const body = new ReadableStream({
      start(stream) {
        for (const projectId of ['unrelated', value.projectId]) {
          const payload = JSON.stringify({ ok: true, value: { ...value, projectId } })
          stream.enqueue(new TextEncoder().encode('data: ' + payload + '\n\n'))
        }
      },
      cancel,
    })
    const send = vi.fn(() => Promise.resolve(new Response(body, { headers: { 'content-type': 'text/event-stream' } })))
    vi.stubGlobal('fetch', send)
    try {
      await fiber.await()
      const provider = providers.get('modeling')
      if (!provider) throw new Error('Missing resource provider')
      const frames = provider.open(address, controller)[Symbol.asyncIterator]()
      expect(await frames.next()).toEqual({ done: false, value: { ok: true, value } })
      expect(send).toHaveBeenCalledWith('api/modeling/stream/resource?address=' + encodeURIComponent(address), expect.anything())
      controller.abort()
      expect((await frames.next()).done).toBe(true)
      expect(cancel).toHaveBeenCalledOnce()
    } finally {
      controller.abort()
      await fiber.dispose()
    }
    expect(providers.size).toBe(0)
  })
})

describe('Phase 2 Client plugin lifecycle', () => {
  it('mounts and clears the main slot, sidebar, dictionary, styles and navigation twice', async () => {
    const { ctx, registrations, dictionary, listeners, triggers, resources, selectPanel } = mockClient()
    const style = 'style[data-plugin="@modeling/dsh-modeling-ui"]'
    for (let round = 0; round < 2; round++) {
      const fiber = ctx.plugin(apply)
      await fiber.await()
      expect([...registrations]).toEqual(['main', 'sidebar.panellist', 'conversation.input.dock', 'tool.call.toolview', 'settings.section'])
      expect([...resources]).toEqual(['modeling'])
      expect([...triggers]).toEqual(['modeling-scenarios'])
      expect([...dictionary]).toEqual(['modeling'])
      expect(document.head.querySelectorAll(style)).toHaveLength(1)
      await fiber.dispose()
      expect(registrations.size).toBe(0)
      expect(dictionary.size).toBe(0)
      expect(listeners.size).toBe(0)
      expect(triggers.size).toBe(0)
      expect(resources.size).toBe(0)
      expect(selectPanel).toHaveBeenLastCalledWith(null)
      expect(document.head.querySelectorAll(style)).toHaveLength(0)
    }
  })

  it.each(['ui', 'visualizers'])('loads the built %s client through the injected lazy factory', async (pkg) => {
    const load = vi.fn<(entry: {
      readonly id: string
      factory(resolveModule: (id: string) => unknown): unknown
    }) => void>()
    vi.stubGlobal('__ModuleLoader__', { load })

    const file = new URL('../../dsh-modeling-' + pkg + '/lib/client.js', import.meta.url)
    await import(file.href)
    const entry = load.mock.lastCall?.[0]
    if (entry === undefined) throw new Error('Missing Client factory')
    expect(entry.id).toBe('@modeling/dsh-modeling-' + pkg)
    const factoryRequire = vi.fn((id: string) => {
      if (id === 'react') return react
      if (id === 'react-dom') return {}
      if (id === 'react-dom/client') return reactClient
      if (id === 'react/jsx-runtime') return jsxRuntime
      if (id === '@deepseek-ai/dsh-client-ui-primitives') return {}
      throw new Error('Unexpected client dependency: ' + id)
    })
    const result: unknown = entry.factory(factoryRequire)
    expect(result === null || typeof result !== 'object' ? undefined : typeof Reflect.get(result, 'apply')).toBe('function')
    if (pkg === 'visualizers') {
      expect(factoryRequire).toHaveBeenCalledWith('react-dom/client')
      if (!result || typeof result !== 'object') throw new Error('Missing visualizer exports')
      expect(typeof Reflect.get(result, 'GraphdbRelationshipPanel')).toBe('function')
      expect(typeof Reflect.get(result, 'WorkbenchGraph')).toBe('function')
    }
    if (pkg === 'ui') {
      expect(factoryRequire).toHaveBeenCalledWith('react')
      expect(factoryRequire).toHaveBeenCalledWith('react/jsx-runtime')
      expect(factoryRequire).toHaveBeenCalledWith('@deepseek-ai/dsh-client-ui-primitives')
    }
    expect(document.head.querySelector('style[data-plugin^="@modeling/"]')).toBeNull()
    if (pkg === 'ui' && result !== null && typeof result === 'object' && 'apply' in result) {
      const applyBuilt = result.apply
      if (typeof applyBuilt !== 'function') throw new Error('Missing built apply')
      const { ctx } = mockClient()
      const fiber = ctx.plugin((scope) => { Reflect.apply(applyBuilt, undefined, [scope]) })
      try {
        await fiber.await()
        const cssText = document.head.querySelector('style[data-plugin="@modeling/dsh-modeling-ui"]')?.textContent ?? ''
        const nodeRule = /\.modeling-studio\s+\.modeling-studio-node\s*\{([^}]*)\}/.exec(cssText)?.[1]
        expect(nodeRule).toBeDefined()
        expect(nodeRule).not.toMatch(/\bposition\s*:/)
        expect(nodeRule).not.toMatch(/\boverflow\s*:\s*hidden/)
        expect(/\.modeling-studio-canvas\s+\.react-flow__handle\s*\{([^}]*)\}/.exec(cssText)?.[1]).toMatch(/\bz-index\s*:\s*[1-9]/)
      } finally {
        await fiber.dispose()
      }
      expect(document.head.querySelector('style[data-plugin^="@modeling/"]')).toBeNull()
    }
  })
})
