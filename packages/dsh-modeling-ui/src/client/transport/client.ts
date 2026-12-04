/** Client transport adapter for Harness RPC and authenticated exact HTTP routes. */
import type { ConnectionHandle, RpcFetch } from '@deepseek-ai/dsh-client-connection/client'
import {
  MODELING_RPC_ENDPOINTS, MODELING_STREAM_ROUTES, MODELING_UPLOAD_ROUTES, modelingFailureSchema,
} from '@modeling/dsh-modeling-protocol'
import type { ModelingRpcEndpoint, ModelingRpcRequest, ModelingRpcResult } from '@modeling/dsh-modeling-protocol'
import type { z } from 'zod'

type StreamPath = keyof typeof MODELING_STREAM_ROUTES
type UploadPath = keyof typeof MODELING_UPLOAD_ROUTES

interface ExactRouteOptions {
  readonly signal: AbortSignal
  readonly query?: URLSearchParams
}

const INITIAL_RETRY_MS = 500
const MAX_RETRY_MS = 10_000
const MAX_EVENT_CHARS = 8 * 1024 * 1024

interface Parser<Output> {
  parse(input: unknown): Output
}

const responses: { readonly [Name in ModelingRpcEndpoint]: { readonly response: Parser<ModelingRpcResult<Name>> } } = MODELING_RPC_ENDPOINTS
const streams: { readonly [Path in StreamPath]: Parser<z.output<(typeof MODELING_STREAM_ROUTES)[Path]>> } = MODELING_STREAM_ROUTES
const uploads: { readonly [Path in UploadPath]: Parser<z.output<(typeof MODELING_UPLOAD_ROUTES)[Path]>> } = MODELING_UPLOAD_ROUTES

function routeUrl(path: string, query?: URLSearchParams): string {
  const search = query?.toString()
  // Resolve beneath the page's base the same way Connection resolves unary RPC.
  return path.slice(1) + (search === undefined || search === '' ? '' : '?' + search)
}

function retryDelay(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve()
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', finish)
      resolve()
    }
    const timer = setTimeout(finish, ms)
    signal.addEventListener('abort', finish, { once: true })
  })
}

async function* sseData(body: ReadableStream<Uint8Array>, signal: AbortSignal): AsyncGenerator {
  const decoder = new TextDecoder()
  const decoded = new TransformStream<Uint8Array, string>({
    transform(chunk, controller) { controller.enqueue(decoder.decode(chunk, { stream: true })) },
    flush(controller) { controller.enqueue(decoder.decode()) },
  })
  const reader = body.pipeThrough(decoded, { signal }).getReader()
  let buffer = ''
  let data: string[] = []
  let size = 0
  try {
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) return
      buffer += chunk.value
      let lineEnd = /\r\n|\n|\r(?!$)/.exec(buffer)
      while (lineEnd !== null) {
        const line = buffer.slice(0, lineEnd.index)
        buffer = buffer.slice(lineEnd.index + lineEnd[0].length)
        if (line === '') {
          if (data.length > 0) {
            const value: unknown = JSON.parse(data.join('\n'))
            yield value
            data = []
            size = 0
          }
        } else if (line === 'data' || line.startsWith('data:')) {
          const field = line.slice(5).replace(/^ /, '')
          size += field.length + 1
          if (size > MAX_EVENT_CHARS) throw new Error('Modeling SSE event is too large')
          data.push(field)
        }
        lineEnd = /\r\n|\n|\r(?!$)/.exec(buffer)
      }
      if (buffer.length > MAX_EVENT_CHARS) throw new Error('Modeling SSE line is too large')
    }
  } finally {
    try {
      await reader.cancel()
    } finally {
      reader.releaseLock()
    }
  }
}

/** Typed application transport without carrier details in UI components. */
export class ModelingClientTransport {
  /**
   * Binds the transport to the Harness Client.
   * @param connection - Connection service supplying the authenticated unary channel.
   * @param send - exact-route carrier, defaulting to the same document origin used by Connection.
   */
  constructor(
    private readonly connection: Pick<ConnectionHandle, 'rpc'>,
    private readonly send: RpcFetch = (path, init) => globalThis.fetch(path, init),
  ) {}

  /**
   * Invokes a unary modeling endpoint.
   * @param name - reserved endpoint identifier.
   * @param request - endpoint-specific request.
   * @param signal - optional cancellation signal.
   * @returns validated endpoint response.
   */
  async call<Name extends ModelingRpcEndpoint>(
    name: Name, request: ModelingRpcRequest<Name>, signal?: AbortSignal,
  ): Promise<ModelingRpcResult<Name>> {
    const result = await this.connection.rpc.call('/api', name, request, signal)
    if (!result.ok && !modelingFailureSchema.safeParse(result.error).success) {
      throw new Error(result.error.message)
    }
    return responses[name].response.parse(result)
  }

  /**
   * Subscribes until aborted and reconnects with a fresh server snapshot after disconnects.
   * @param path - protocol-owned SSE route.
   * @param onFrame - recipient of validated frames.
   * @param options - cancellation, query parameters and optional connection-state callback.
   * @returns a promise that settles when the subscription stops.
   */
  async subscribeSse<Path extends StreamPath>(
    path: Path,
    onFrame: (frame: z.output<(typeof MODELING_STREAM_ROUTES)[Path]>) => void,
    options: ExactRouteOptions & { readonly onDisconnect?: (error: unknown) => void },
  ): Promise<void> {
    const { signal, query, onDisconnect } = options
    let retry = INITIAL_RETRY_MS
    for (;;) {
      try {
        signal.throwIfAborted()
        const response = await this.send(routeUrl(path, query), {
          method: 'GET', credentials: 'same-origin', headers: { accept: 'text/event-stream' }, signal,
        })
        const mediaType = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase()
        if (!response.ok || response.body === null || mediaType !== 'text/event-stream') {
          await response.body?.cancel()
          throw new Error(`Modeling SSE unavailable (HTTP ${response.status})`)
        }
        for await (const input of sseData(response.body, signal)) {
          signal.throwIfAborted()
          onFrame(streams[path].parse(input))
          retry = INITIAL_RETRY_MS
        }
        throw new Error('Modeling SSE disconnected')
      } catch (error) {
        if (signal.aborted) return
        onDisconnect?.(error)
      }
      await retryDelay(retry, signal)
      retry = Math.min(retry * 2, MAX_RETRY_MS)
    }
  }

  /**
   * Sends a binary upload to a protocol-owned route without materializing an ArrayBuffer.
   * @param path - reserved upload route.
   * @param body - browser file/blob or byte stream.
   * @param options - cancellation and optional query parameters.
   * @returns validated upload response.
   */
  async uploadStream<Path extends UploadPath>(
    path: Path,
    body: Blob | ReadableStream<Uint8Array>,
    options: ExactRouteOptions,
  ): Promise<z.output<(typeof MODELING_UPLOAD_ROUTES)[Path]>> {
    const init: RequestInit & { readonly duplex: 'half' } = {
      method: 'POST', body, duplex: 'half', credentials: 'same-origin', signal: options.signal,
      headers: { 'content-type': body instanceof Blob && body.type ? body.type : 'application/octet-stream' },
    }
    const response = await this.send(routeUrl(path, options.query), init)
    return uploads[path].parse(await response.json())
  }
}
