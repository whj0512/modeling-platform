/** Checks the Host bridge and storage lifecycle without external services. */
import { Context } from '@deepseek-ai/cordis'
import type { ConnectionFetchRoute, ConnectionRpcEndpointMatcher, ConnectionRpcHandler, HostConnectionHandle, PeerScope } from '@deepseek-ai/dsh-client-connection'
import { MODELING_ERROR_CODES } from '@modeling/dsh-modeling-protocol'
import { describe, expect, it, vi } from 'vitest'

import { ModelingHostTransport, registerHealthChecks } from '../src/transport/rpc-bridge.ts'

const heartbeat = '/api/modeling/stream/heartbeat'
const request = (signal?: AbortSignal) => new Request('http://localhost' + heartbeat, signal === undefined ? {} : { signal })

async function mount() {
  const ctx = new Context()
  const routes = new Map<string, ConnectionFetchRoute>()
  const interceptors = new Map<ConnectionRpcEndpointMatcher, ConnectionRpcHandler>()
  const connection: Pick<HostConnectionHandle, 'rpc' | 'fetch'> = {
    rpc: {
      intercept(channel, matches, handler) {
        expect(channel).toBe('/api')
        interceptors.set(matches, handler)
        return async () => { interceptors.delete(matches) }
      },
      handle() { throw new Error('Expected only a shared channel interceptor') },
    },
    fetch: {
      register(route) {
        routes.set(route.path, route)
        return async () => { routes.delete(route.path) }
      },
    },
  }
  const plugin = ctx.plugin((pluginCtx) => {
    const transport = new ModelingHostTransport(pluginCtx, connection)
    transport.mount()
    registerHealthChecks(transport)
    transport.register('modeling.templates.list', () => Promise.reject(Object.assign(new Error('Missing template'), {
      code: MODELING_ERROR_CODES.NOT_FOUND, details: { resource: 'template' }, internal: true,
    })))
  })
  await plugin.await()
  return { plugin, routes, interceptors }
}

describe('Phase 0 Host transport and lifecycle', () => {
  it('dispatches ping, validates its request and releases the interceptor', async () => {
    const { plugin, interceptors, routes } = await mount()
    try {
      const first = interceptors.entries().next().value
      if (first === undefined) throw new Error('Missing modeling RPC interceptor')
      const [matches, handler] = first
      expect(matches('modeling.ping')).toBe(true)
      expect(matches('sessions/list')).toBe(false)
      const peer = { principal: { kind: 'owner' } } as PeerScope
      const signal = new AbortController().signal
      await expect(handler('modeling.ping', {}, signal, peer)).resolves.toEqual({ ok: true, value: { message: 'pong' } })
      await expect(handler('modeling.ping', { extra: true }, signal, peer)).resolves.toMatchObject({
        ok: false, error: { code: MODELING_ERROR_CODES.INVALID_INPUT },
      })
      await expect(handler('modeling.templates.list', {}, signal, peer)).resolves.toEqual({
        ok: false, error: { code: MODELING_ERROR_CODES.NOT_FOUND, message: 'Missing template', details: { resource: 'template' } },
      })
      await expect(handler('modeling.projects.resolveByWorkspace', {}, signal, peer)).resolves.toMatchObject({
        ok: false, error: { code: MODELING_ERROR_CODES.NOT_FOUND },
      })
    } finally {
      await plugin.dispose()
    }
    expect(interceptors.size).toBe(0)
    expect(routes.size).toBe(0)
  })

  it('sends a fresh snapshot and closes timers on request abort, reader cancellation and plugin disposal', async () => {
    vi.useFakeTimers()
    const { plugin, routes } = await mount()
    try {
      const route = routes.get(heartbeat)
      if (route === undefined) throw new Error('Missing heartbeat route')
      expect(route.methods).toEqual(['GET'])
      expect(route.requestBody).toBe('buffered')
      const controller = new AbortController()
      const response = await route.fetch(request(controller.signal))
      expect(response.headers.get('cache-control')).toBe('no-cache, no-transform')
      const reader = response.body?.getReader()
      if (reader === undefined) throw new Error('Missing heartbeat body')
      const decoder = new TextDecoder()
      expect(decoder.decode((await reader.read()).value)).toContain('"count":0')
      await vi.advanceTimersByTimeAsync(1000)
      expect(decoder.decode((await reader.read()).value)).toContain('"count":1')
      controller.abort()
      await expect(reader.read()).resolves.toMatchObject({ done: true })
      expect(vi.getTimerCount()).toBe(0)

      const resumed = (await route.fetch(request())).body?.getReader()
      if (resumed === undefined) throw new Error('Missing resumed heartbeat body')
      expect(decoder.decode((await resumed.read()).value)).toContain('"count":1')
      await resumed.cancel()
      expect(vi.getTimerCount()).toBe(0)

      const active = (await route.fetch(request())).body?.getReader()
      if (active === undefined) throw new Error('Missing active heartbeat body')
      await active.read()
      await plugin.dispose()
      await expect(active.read()).resolves.toMatchObject({ done: true })
      expect(vi.getTimerCount()).toBe(0)
      expect(routes.size).toBe(0)
    } finally {
      await plugin.dispose()
      vi.useRealTimers()
    }
  })

})
