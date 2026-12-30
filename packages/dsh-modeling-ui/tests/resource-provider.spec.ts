/** Exercises exact resource routing and transport teardown with deterministic SSE bodies. */
import { describe, expect, it, vi } from 'vitest'
import type { RpcFetch } from '@deepseek-ai/dsh-client-connection/client'
import { MODELING_ERROR_CODES } from '@modeling/dsh-modeling-protocol'
import { modelingResource } from '../src/client/resource-provider.ts'
import { ModelingClientTransport } from '../src/client/transport/client.ts'

const projectId = 'project-test'
const summary = {
  featureCount: 0, requirementCount: 0, testableCount: 0, coveredCount: 0, partialCount: 0, missingCount: 0, dslFileCount: 0,
}
const syncStatus = { status: 'never-synced' }
const graphdbConfig = { repoUrl: 'http://localhost:7200', repoId: 'test' }

function channel() {
  const cancel = vi.fn()
  let push: (frame: unknown) => void = () => { throw new Error('No stream reader') }
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      push = (frame) => { controller.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(frame) + '\n\n')) }
    },
    cancel,
  })
  return { push, cancel, response: new Response(body, { headers: { 'content-type': 'text/event-stream' } }) }
}

describe('Modeling resource provider', () => {
  it('INV-03 shares a single stream for pinned tabs and isolates errors and rapid address changes', async () => {
    const first = channel()
    const batch = channel()
    const last = channel()
    const send = vi.fn<RpcFetch>()
      .mockResolvedValueOnce(first.response).mockResolvedValueOnce(batch.response).mockResolvedValueOnce(last.response)
    const transport = new ModelingClientTransport({ rpc: { call: vi.fn() } }, send)
    const graph = 'dsh-resource://modeling/graph/' + projectId
    const current = new AbortController()
    const output = modelingResource(transport, graph, current.signal)
    const pending = output.next()
    await Promise.resolve()
    expect(send).toHaveBeenCalledTimes(1)
    const tabs = Array.from({ length: 8 }, (_, i) => {
      const address = 'dsh-resource://modeling/workflow-run/run-' + String(i)
      const controller = new AbortController()
      const stream = modelingResource(transport, address, controller.signal)
      return { address, controller, stream, next: stream.next() }
    })
    const value = { projectId, features: [], syncStatus, graphdbConfig }
    first.push({ ok: true, value: { ...value, graphdbConfig: { ...graphdbConfig, repoId: 'stale' } } })
    await Promise.resolve()
    expect(send).toHaveBeenCalledTimes(2)
    expect(send).toHaveBeenLastCalledWith('api/modeling/stream/resources', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ addresses: [graph, ...tabs.map(tab => tab.address)] }),
    }))
    expect(send.mock.calls[0]?.[1].signal?.aborted).toBe(true)
    const error = { code: MODELING_ERROR_CODES.NOT_FOUND, message: 'Record missing', details: {} }
    batch.push({ ok: true, value: { address: tabs[0]?.address, result: { ok: false, error } } })
    batch.push({ ok: true, value: { address: graph, result: { ok: true, value } } })
    expect((await pending).value).toEqual({ ok: true, value })
    expect(await tabs[0]?.next).toMatchObject({ value: { ok: false, error: { message: error.message } } })
    expect(first.cancel).toHaveBeenCalledOnce()
    for (const tab of tabs) tab.controller.abort()
    await Promise.all(tabs.map(tab => tab.next))
    expect(send).toHaveBeenCalledTimes(3)
    expect(send.mock.calls[1]?.[1].signal?.aborted).toBe(true)
    expect(send.mock.calls[2]?.[0]).toBe('api/modeling/stream/resource?address=' + encodeURIComponent(graph))
    last.push({ ok: true, value })
    expect((await output.next()).value).toEqual({ ok: true, value })
    current.abort()
    expect((await output.next()).done).toBe(true)
    expect(batch.cancel).toHaveBeenCalledOnce()
    expect(last.cancel).toHaveBeenCalledOnce()
    expect(send).toHaveBeenCalledTimes(3)
  })

  it.each([
    { address: 'graph/project-test', value: { projectId, features: [], syncStatus, graphdbConfig } },
    { address: 'workbench/project-test', value: { projectId, features: [], summary, graphdbSyncStatus: syncStatus, warnings: [] } },
    { address: 'diff/project-test?left=a&right=b&mode=chunks', value: {
      projectId, mode: 'chunks', left: 'a', right: 'b', comparison: { added: [], modified: [], removed: [] }, documents: [], chunks: [],
    } },
  ])('streams $address and cancels without leaving a reader', async ({ address, value }) => {
    const cancel = vi.fn()
    const body = new ReadableStream<Uint8Array>({
      start(stream) {
        stream.enqueue(new TextEncoder().encode('data: ' + JSON.stringify({ ok: true, value }) + '\n\n'))
      },
      cancel,
    })
    const transport = new ModelingClientTransport({ rpc: { call: vi.fn() } },
      () => Promise.resolve(new Response(body, { headers: { 'content-type': 'text/event-stream' } })))
    const controller = new AbortController()
    const stream = modelingResource(transport, 'dsh-resource://modeling/' + address, controller.signal)
    expect((await stream.next()).value).toEqual({ ok: true, value })
    controller.abort()
    expect((await stream.next()).done).toBe(true)
    expect(cancel).toHaveBeenCalledOnce()
  })

  it('yields an error frame on terminal transport failure', async () => {
    const transport = new ModelingClientTransport({ rpc: { call: vi.fn() } })
    vi.spyOn(transport, 'subscribeSse').mockRejectedValue(new Error('Disconnected'))
    const stream = modelingResource(transport, 'dsh-resource://modeling/graph/project-test', new AbortController().signal)
    expect((await stream.next()).value).toMatchObject({ ok: false, error: { message: 'Disconnected' } })
    expect((await stream.next()).done).toBe(true)
  })
})
