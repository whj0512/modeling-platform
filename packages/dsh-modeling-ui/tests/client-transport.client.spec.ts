/** Verifies SSE snapshots, reconnection, cancellation and upload request routing. */
import { describe, expect, it, vi } from 'vitest'
import type { ClientConnectionRpc, RpcFetch } from '@deepseek-ai/dsh-client-connection/client'

import { ModelingClientTransport } from '../src/client/transport/client.ts'

const rpc: ClientConnectionRpc = { call: async () => ({ ok: true, value: { message: 'pong' } }) }

describe('Phase 0 Client transport', () => {
  it('delegates unary RPC to Client Connection and validates the returned envelope', async () => {
    const call = vi.spyOn(rpc, 'call')
    const transport = new ModelingClientTransport({ rpc })
    const signal = new AbortController().signal
    try {
      await expect(transport.call('modeling.ping', {}, signal)).resolves.toEqual({ ok: true, value: { message: 'pong' } })
      expect(call).toHaveBeenCalledWith('/api', 'modeling.ping', {}, signal)
      call.mockResolvedValueOnce({ ok: true, value: { message: 'unexpected' } })
      await expect(transport.call('modeling.ping', {})).rejects.toThrow()
    } finally {
      call.mockRestore()
    }
  })

  it('recovers from a split, disconnected SSE stream and cancels its replacement', async () => {
    vi.useFakeTimers()
    const cancel = vi.fn()
    const encoder = new TextEncoder()
    const first = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode('event: heartbeat\r\ndata: {"ok":true,\r'))
        controller.enqueue(encoder.encode('\ndata: "value":{"count":5}}\r\n\r\n'))
        controller.close()
      },
    })
    const second = new ReadableStream({
      start(controller) { controller.enqueue(encoder.encode('data: {"ok":true,"value":{"count":11}}\n\n')) },
      cancel,
    })
    const headers = { 'content-type': 'text/event-stream; charset=utf-8' }
    const send = vi.fn<RpcFetch>()
      .mockResolvedValueOnce(new Response(first, { headers }))
      .mockResolvedValueOnce(new Response(second, { headers }))
    const transport = new ModelingClientTransport({ rpc }, send)
    const controller = new AbortController()
    const counts: number[] = []
    const onDisconnect = vi.fn()
    try {
      const subscription = transport.subscribeSse('/api/modeling/stream/heartbeat', (frame) => {
        if (frame.ok) counts.push(frame.value.count)
      }, { signal: controller.signal, onDisconnect })
      await vi.advanceTimersByTimeAsync(0)
      expect(counts).toEqual([5])
      expect(onDisconnect).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(499)
      expect(send).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(1)
      expect(counts).toEqual([5, 11])
      expect(send).toHaveBeenLastCalledWith('api/modeling/stream/heartbeat', expect.objectContaining({ signal: controller.signal }))
      controller.abort()
      await subscription
      expect(cancel).toHaveBeenCalledTimes(1)
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      controller.abort()
      vi.useRealTimers()
    }
  })

  it('passes a binary upload directly to the carrier and validates a structured failure', async () => {
    const body = new Blob(['archive'], { type: 'application/zip' })
    const signal = new AbortController().signal
    const failure = { ok: false, error: { code: 'modeling/invalid-input', message: 'Invalid archive', details: {} } }
    const send = vi.fn<RpcFetch>().mockResolvedValue(Response.json(failure, { status: 400 }))
    const result = await new ModelingClientTransport({ rpc }, send).uploadStream('/api/modeling/upload/skill-zip', body, { signal })
    expect(send).toHaveBeenCalledWith('api/modeling/upload/skill-zip', expect.objectContaining({
      method: 'POST', body, signal, duplex: 'half', headers: { 'content-type': 'application/zip' },
    }))
    expect(result).toEqual(failure)
  })
})
