/** Exercises exact resource routing and transport teardown with deterministic SSE bodies. */
import { describe, expect, it, vi } from 'vitest'
import { modelingResource } from '../src/client/resource-provider.ts'
import { ModelingClientTransport } from '../src/client/transport/client.ts'

const projectId = 'project-test'
const summary = {
  featureCount: 0, requirementCount: 0, testableCount: 0, coveredCount: 0, partialCount: 0, missingCount: 0, dslFileCount: 0,
}
const syncStatus = { status: 'never-synced' }
const graphdbConfig = { repoUrl: 'http://localhost:7200', repoId: 'test' }

describe('Modeling resource provider', () => {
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
