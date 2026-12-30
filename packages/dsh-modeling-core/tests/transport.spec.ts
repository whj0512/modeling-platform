/** Checks the Host bridge and storage lifecycle without external services. */
import { Context } from '@deepseek-ai/cordis'
import { Peer, serverResponseSchema } from '@deepseek-ai/dsh-client-connection'
import type { ConnectionFetchRoute, HostConnectionHandle } from '@deepseek-ai/dsh-client-connection'
import { MODELING_ERROR_CODES, MODELING_STREAM_ROUTES, workflowRunCheckpointSchema } from '@modeling/dsh-modeling-protocol'
import { describe, expect, it, vi } from 'vitest'

import { ModelingHostTransport, registerHealthChecks } from '../src/transport/rpc-bridge.ts'

const heartbeat = '/api/modeling/stream/heartbeat'
const ping = '/api/modeling.ping'
const templates = '/api/modeling.templates.list'
const pingEnvelope = { type: 'client-request', rpcId: 'phase0-ping', method: 'modeling.ping', payload: {} }
const request = (signal?: AbortSignal) => new Request('http://localhost' + heartbeat, signal === undefined ? {} : { signal })

function post(path: string, body: string, contentType = 'application/json'): Request {
  return new Request('http://localhost' + path, { method: 'POST', body, headers: { 'content-type': contentType } })
}

async function mount() {
  const ctx = new Context()
  const browserPeer = new Peer(ctx, { principal: { kind: 'owner' } })
  const routes = new Map<string, ConnectionFetchRoute>()
  const connection: Pick<HostConnectionHandle, 'fetch' | 'browserPeer'> = {
    browserPeer,
    fetch: {
      register(route) {
        if (routes.has(route.path)) throw new Error('Exact route already registered')
        routes.set(route.path, route)
        return async () => { routes.delete(route.path) }
      },
    },
  }
  const listTemplates = vi.fn(() => Promise.reject(Object.assign(new Error('Missing template'), {
    code: MODELING_ERROR_CODES.NOT_FOUND, details: { resource: 'template' }, internal: true,
  })))
  const plugin = ctx.plugin((pluginCtx) => {
    const transport = new ModelingHostTransport(pluginCtx, connection)
    registerHealthChecks(transport)
    transport.register('modeling.templates.list', listTemplates)
  })
  await plugin.await()
  return { plugin, routes, browserPeer, listTemplates }
}

describe('Phase 0 Host transport and lifecycle', () => {
  it('INV-03 isolates missing records, supports a burst of pinned runs and releases all holders', async () => {
    const ctx = new Context()
    const browserPeer = new Peer(ctx, { principal: { kind: 'owner' } })
    const path = '/api/modeling/stream/resources'
    const routes = new Map<string, ConnectionFetchRoute>()
    const closed = vi.fn()
    const open = vi.fn()
    const plugin = ctx.plugin((owner) => {
      const transport = new ModelingHostTransport(owner, { browserPeer, fetch: {
        register(route) {
          routes.set(route.path, route)
          return async () => { routes.delete(route.path) }
        },
      } })
      transport.registerResourceBatch(async (address, publish, signal) => {
        open(address)
        if (address.endsWith('/missing')) throw Object.assign(new Error('Missing'), {
          code: MODELING_ERROR_CODES.NOT_FOUND, details: {},
        })
        const run = workflowRunCheckpointSchema.parse({
          recordSchemaVersion: 1, runId: address.split('/').at(-1), projectId: 'project', workflowId: 'wf-1',
          workflowVersion: '1', sessionId: 'session', parentToolCallId: 'call', rootArgs: {}, stages: {},
          dialogueTurns: [], gateResults: [], deliverables: [], status: 'running', updatedAt: '2026-12-10T00:00:00Z',
        })
        publish(run)
        await new Promise<void>((resolve) => {
          signal.addEventListener('abort', () => { closed(address); resolve() }, { once: true })
        })
      })
    })
    await plugin.await()
    try {
      const route = routes.get(path)
      if (!route) throw new Error('Missing resource batch route')
      expect(route.methods).toEqual(['POST'])
      expect(route.requestBody).toBe('buffered')
      expect((await route.fetch(post(path, '{}', 'text/plain'))).status).toBe(415)
      for (const invalid of ['{', '{}', '{"addresses":[]}', '{"addresses":[null]}']) {
        expect((await route.fetch(post(path, invalid))).status).toBe(400)
      }
      expect(open).not.toHaveBeenCalled()
      const prefix = 'dsh-resource://modeling/workflow-run/'
      const addresses = Array.from({ length: 40 }, (_, index) => prefix + 'run-' + String(index))
      const missing = prefix + 'missing'
      const response = await route.fetch(post(path, JSON.stringify({ addresses: [missing, ...addresses, addresses[0]] })))
      const reader = response.body?.getReader()
      if (!reader) throw new Error('Missing shared stream')
      const snapshots: string[] = []
      for (let i = 0; i <= addresses.length; i++) {
        const chunk = new TextDecoder().decode((await reader.read()).value)
        const frame = MODELING_STREAM_ROUTES[path].parse(JSON.parse(chunk.split('data: ')[1] ?? ''))
        if (!frame.ok) throw new Error(frame.error.message)
        const { address, result } = frame.value
        if (address === missing) {
          expect(result).toMatchObject({ ok: false, error: { code: MODELING_ERROR_CODES.NOT_FOUND } })
        } else {
          expect(result).toMatchObject({ ok: true, value: { runId: address.slice(prefix.length) } })
          snapshots.push(address)
        }
      }
      expect(snapshots).toEqual(addresses)
      expect(open).toHaveBeenCalledTimes(41)
      expect(closed).not.toHaveBeenCalled()
      await reader.cancel()
      expect(closed).toHaveBeenCalledTimes(40)
    } finally {
      await plugin.dispose()
      await browserPeer.dispose()
    }
    expect(routes.size).toBe(0)
  })

  it('dispatches exact POST routes with standard RPC envelopes and disposes registrations', async () => {
    const { plugin, routes, browserPeer, listTemplates } = await mount()
    try {
      expect([...routes.keys()]).toEqual([ping, heartbeat, templates])
      expect(routes.has('/api/modeling.projects.resolveByWorkspace')).toBe(false)
      const pingRoute = routes.get(ping)
      const templateRoute = routes.get(templates)
      if (pingRoute === undefined || templateRoute === undefined) throw new Error('Missing modeling RPC routes')
      expect(pingRoute.methods).toEqual(['POST'])
      expect(pingRoute.requestBody).toBe('buffered')

      const pingResponse = await pingRoute.fetch(post(ping, JSON.stringify(pingEnvelope), 'Application/JSON; charset=utf-8'))
      expect(pingResponse.status).toBe(200)
      expect(pingResponse.headers.get('content-type')).toBe('application/json')
      expect(serverResponseSchema.parse(await pingResponse.json())).toEqual({
        type: 'server-response', rpcId: pingEnvelope.rpcId, result: { ok: true, value: { message: 'pong' } },
      })

      const templateRequest = post(templates, JSON.stringify({
        ...pingEnvelope, rpcId: 'phase0-templates', method: 'modeling.templates.list',
      }))
      const failureResponse = await templateRoute.fetch(templateRequest)
      expect(listTemplates).toHaveBeenCalledExactlyOnceWith({}, { signal: templateRequest.signal, peer: browserPeer })
      expect(serverResponseSchema.parse(await failureResponse.json())).toEqual({
        type: 'server-response', rpcId: 'phase0-templates',
        result: { ok: false, error: { code: MODELING_ERROR_CODES.NOT_FOUND, message: 'Missing template', details: { resource: 'template' } } },
      })
    } finally {
      await plugin.dispose()
      await browserPeer.dispose()
    }
    expect(routes.size).toBe(0)
  })

  it('rejects invalid HTTP bodies, envelopes, method names and payloads before calling the endpoint', async () => {
    const { plugin, routes, browserPeer, listTemplates } = await mount()
    try {
      const route = routes.get(templates)
      if (route === undefined) throw new Error('Missing templates RPC route')
      expect((await route.fetch(post(templates, '{}', 'text/plain'))).status).toBe(415)
      expect((await route.fetch(post(templates, '{'))).status).toBe(400)

      const invalidRequests = [
        { body: { type: 'unknown', rpcId: 'invalid-type' }, rpcId: 'invalid-type' },
        { body: { method: 'modeling.templates.list' }, rpcId: 'invalid-request' },
        { body: { ...pingEnvelope, rpcId: 'wrong-method' }, rpcId: 'wrong-method' },
        { body: { ...pingEnvelope, rpcId: 'invalid-payload', method: 'modeling.templates.list', payload: { extra: true } }, rpcId: 'invalid-payload' },
      ]
      for (const { body, rpcId } of invalidRequests) {
        const response = await route.fetch(post(templates, JSON.stringify(body)))
        expect(response.status).toBe(200)
        expect(serverResponseSchema.parse(await response.json())).toMatchObject({
          type: 'server-response', rpcId, result: { ok: false, error: { code: MODELING_ERROR_CODES.INVALID_INPUT } },
        })
      }
      expect(listTemplates).not.toHaveBeenCalled()
    } finally {
      await plugin.dispose()
      await browserPeer.dispose()
    }
  })

  it('sends a fresh snapshot and closes timers on request abort, reader cancellation and plugin disposal', async () => {
    vi.useFakeTimers()
    const { plugin, routes, browserPeer } = await mount()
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
      await browserPeer.dispose()
      vi.useRealTimers()
    }
  })
})
