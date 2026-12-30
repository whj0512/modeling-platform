/** Host transport through the authenticated Harness Connection registries. */
import type { Context } from '@deepseek-ai/cordis'
import { clientRequestSchema, RpcId } from '@deepseek-ai/dsh-client-connection'
import type { ConnectionRpcResult, HostConnectionHandle, PeerScope, ServerResponse } from '@deepseek-ai/dsh-client-connection'
import {
  MODELING_ERROR_CODES, MODELING_RPC_ENDPOINTS, MODELING_STREAM_ROUTES, MODELING_UPLOAD_ROUTES,
  failureResultSchema, modelingFailureSchema, resourceSubscriptionSchema,
} from '@modeling/dsh-modeling-protocol'
import type { ModelingResourcePayload, ModelingRpcEndpoint, ModelingRpcRequest, ModelingRpcResult, Result } from '@modeling/dsh-modeling-protocol'

// Host exceptions can carry extra fields that do not belong on the wire.
const businessFailureSchema = modelingFailureSchema.unwrap().strip().readonly()
const invalidRequestId = RpcId('invalid-request')

type SuccessfulValue<Name extends ModelingRpcEndpoint> = Extract<ModelingRpcResult<Name>, { ok: true }>['value']
type Validation<T> = { readonly success: true; readonly data: T }
  | { readonly success: false; readonly error: { readonly issues: readonly { readonly message: string }[] } }
const requests: {
  readonly [Name in ModelingRpcEndpoint]: { readonly request: { safeParse(input: unknown): Validation<ModelingRpcRequest<Name>> } }
} = MODELING_RPC_ENDPOINTS

type UploadPath = keyof typeof MODELING_UPLOAD_ROUTES
type UploadValue<Path extends UploadPath> = Extract<ReturnType<(typeof MODELING_UPLOAD_ROUTES)[Path]['parse']>, { ok: true }>['value']

type StreamPath = keyof typeof MODELING_STREAM_ROUTES
type StreamHandler = (
  request: Request,
  emit: (event: string, data: unknown) => void,
  signal: AbortSignal,
) => Promise<void>

function failure(
  code: keyof typeof MODELING_ERROR_CODES,
  message: string,
  issues?: readonly { readonly message: string }[],
) {
  return failureResultSchema.parse({
    ok: false,
    error: {
      code: MODELING_ERROR_CODES[code],
      message,
      details: issues === undefined ? {} : { issues: issues.map(issue => issue.message) },
    },
  })
}

function rpcResponse(rpcId: RpcId, result: ConnectionRpcResult<unknown>): Response {
  return Response.json({ type: 'server-response', rpcId, result } satisfies ServerResponse)
}

/** Registers exact RPC and SSE routes on the authenticated Harness API. */
export class ModelingHostTransport {
  /**
   * Binds the transport to the owning Host plugin.
   * @param ctx - plugin Context used as the lifecycle owner.
   * @param connection - native exact Fetch registry and browser Peer.
   */
  constructor(private readonly ctx: Context, private readonly connection: Pick<HostConnectionHandle, 'fetch' | 'browserPeer'>) {}

  /**
   * Registers and validates a unary request and response on the owning Host.
   * @param name - reserved unary endpoint.
   * @param handler - business request handler.
   * @returns a disposer for the endpoint.
   */
  register<Name extends ModelingRpcEndpoint>(
    name: Name,
    handler: (
      request: ModelingRpcRequest<Name>,
      context: { readonly signal: AbortSignal; readonly peer: PeerScope },
    ) => Promise<SuccessfulValue<Name>>,
  ): () => Promise<void> {
    return this.ctx.effect(() => this.connection.fetch.register({
      path: `/api/${name}`,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (request) => {
        const mediaType = request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase()
        if (mediaType !== 'application/json') {
          return new Response('content type must be application/json', { status: 415 })
        }

        let body: unknown
        try {
          body = await request.json()
        } catch (_error) {
          return new Response('body is not JSON', { status: 400 })
        }

        const envelope = clientRequestSchema.safeParse(body)
        if (!envelope.success) {
          const rawId = typeof body === 'object' && body !== null && 'rpcId' in body ? body.rpcId : undefined
          const rpcId = typeof rawId === 'string' ? RpcId(rawId) : invalidRequestId
          return rpcResponse(rpcId, failure('INVALID_INPUT', 'Invalid client-request message', envelope.error.issues))
        }

        const { rpcId, method, payload } = envelope.data
        if (method !== name) return rpcResponse(rpcId, failure('INVALID_INPUT', 'Request method does not match endpoint'))

        const parsed = requests[name].request.safeParse(payload)
        if (!parsed.success) return rpcResponse(rpcId, failure('INVALID_INPUT', 'Invalid modeling request', parsed.error.issues))

        const { signal } = request
        try {
          signal.throwIfAborted()
          const value = await handler(parsed.data, { signal, peer: this.connection.browserPeer })
          signal.throwIfAborted()
          const result = MODELING_RPC_ENDPOINTS[name].response.parse({ ok: true, value })
          return rpcResponse(rpcId, result)
        } catch (error) {
          const known = businessFailureSchema.safeParse(error)
          if (known.success) return rpcResponse(rpcId, { ok: false, error: known.data })
          if (!signal.aborted) this.ctx.logger.error('Modeling RPC failed', { endpoint: name, error })
          return rpcResponse(rpcId, failure('INTERNAL', 'Modeling request failed'))
        }
      },
    }), `modeling-core: RPC endpoint ${name}`)
  }

  /**
   * Installs an authenticated streaming upload route and bounds it to plugin lifetime.
   * @param path - protocol-owned exact upload route.
   * @param handler - backpressured binary request consumer.
   * @returns the owning route disposer.
   */
  registerUpload<Path extends UploadPath>(
    path: Path, handler: (request: Request, signal: AbortSignal) => Promise<UploadValue<Path>>,
  ): () => Promise<void> {
    return this.ctx.effect(() => {
      const lifetime = new AbortController()
      const dispose = this.connection.fetch.register({
        path, methods: ['POST'], requestBody: 'streaming',
        fetch: async (request) => {
          const signal = AbortSignal.any([request.signal, lifetime.signal])
          try {
            signal.throwIfAborted()
            const value = await handler(request, signal)
            return Response.json(MODELING_UPLOAD_ROUTES[path].parse({ ok: true, value }))
          } catch (error) {
            const known = businessFailureSchema.safeParse(error)
            if (known.success) {
              const status = known.data.code === MODELING_ERROR_CODES.NOT_FOUND ? 404
                : known.data.code === MODELING_ERROR_CODES.CONFLICT ? 409 : 400
              return Response.json({ ok: false, error: known.data }, { status })
            }
            if (!signal.aborted) this.ctx.logger.error('Modeling upload failed', { path, error })
            return Response.json(failure('INTERNAL', 'Modeling upload failed'), { status: 500 })
          } finally {
            if (request.body !== null && !request.body.locked) await request.body.cancel()
          }
        },
      })
      return async () => {
        lifetime.abort()
        await dispose()
      }
    }, `modeling-core: upload route ${path}`)
  }

  /**
   * Installs an exact SSE route and aborts all its active streams on unload.
   * @param path - protocol-owned exact route.
   * @param handler - producer that emits the current snapshot before subsequent events.
   * @returns a disposer for the route and its active producers.
   */
  registerSse(path: Exclude<StreamPath, '/api/modeling/stream/resources'>, handler: StreamHandler): () => Promise<void> {
    return this.registerStreamRoute(path, 'GET', (request, lifetime) =>
      Promise.resolve(this.streamResponse(path, handler, request, lifetime)))
  }

  /**
   * Shares one response across pinned resources without putting a transcript's URIs in a GET URL.
   * @param open - one independent producer per distinct resource, scoped to the shared request.
   * @returns disposer for the route and all active producers.
   */
  registerResourceBatch(open: (
    address: string, publish: (value: ModelingResourcePayload) => void, signal: AbortSignal,
  ) => Promise<void>): () => Promise<void> {
    const path = '/api/modeling/stream/resources'
    return this.registerStreamRoute(path, 'POST', async (request, lifetime) => {
      if (request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') {
        return new Response('content type must be application/json', { status: 415 })
      }
      let input: unknown
      try {
        input = await request.json()
      } catch (_error) {
        return new Response('body is not JSON', { status: 400 })
      }
      const parsed = resourceSubscriptionSchema.safeParse(input)
      if (!parsed.success) return new Response('invalid resource subscription', { status: 400 })
      const addresses = [...new Set(parsed.data.addresses)]
      const handler: StreamHandler = async (_request, emit, signal) => {
        await Promise.all(addresses.map(async (address) => {
          const send = (result: Result<ModelingResourcePayload>) => {
            emit(result.ok ? 'snapshot' : 'failure', { ok: true, value: { address, result } })
          }
          try {
            await open(address, (value) => { send({ ok: true, value }) }, signal)
          } catch (error) {
            if (signal.aborted) return
            const known = businessFailureSchema.safeParse(error)
            if (!known.success) this.ctx.logger.error('Modeling resource failed', { address, error })
            send(known.success ? { ok: false, error: known.data } : failure('INTERNAL', 'Modeling resource failed'))
          }
        }))
      }
      // Every producer may emit its initial snapshot before the HTTP reader attaches.
      return this.streamResponse(path, handler, request, lifetime, Math.max(32, addresses.length + 1))
    })
  }

  private registerStreamRoute(
    path: StreamPath, method: 'GET' | 'POST', open: (request: Request, lifetime: AbortSignal) => Promise<Response>,
  ): () => Promise<void> {
    return this.ctx.effect(() => {
      const lifetime = new AbortController()
      const dispose = this.connection.fetch.register({
        path,
        methods: [method],
        requestBody: 'buffered',
        fetch: request => open(request, lifetime.signal),
      })
      return async () => {
        lifetime.abort()
        await dispose()
      }
    }, `modeling-core: SSE route ${path}`)
  }

  private streamResponse(path: StreamPath, handler: StreamHandler, request: Request, lifetime: AbortSignal, highWaterMark = 32): Response {
    const cancellation = new AbortController()
    const signal = AbortSignal.any([lifetime, request.signal, cancellation.signal])
    const encoder = new TextEncoder()
    let detachAbort = () => {}
    const body = new ReadableStream<Uint8Array>({
      start: (controller) => {
        if (signal.aborted) {
          controller.close()
          return
        }
        const close = () => {
          detachAbort()
          controller.close()
        }
        detachAbort = () => { signal.removeEventListener('abort', close) }
        signal.addEventListener('abort', close, { once: true })
        const emit = (event: string, frame: unknown) => {
          if (signal.aborted) return
          if ((controller.desiredSize ?? 0) <= 0) {
            cancellation.abort()
            return
          }
          if (!/^[a-z][a-z0-9-]*$/.test(event)) throw new Error('Invalid modeling SSE event name')
          const data = MODELING_STREAM_ROUTES[path].parse(frame)
          controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`))
        }
        const run = async () => {
          try {
            await handler(request, emit, signal)
          } catch (error) {
            if (!signal.aborted) {
              this.ctx.logger.error('Modeling SSE producer failed', { path, error })
              emit('failure', failure('INTERNAL', 'Modeling stream failed'))
            }
          } finally {
            if (!signal.aborted) close()
          }
        }
        void run().catch((error: unknown) =>{  this.ctx.logger.error(error) })
      },
      cancel() {
        // The stream is already closed by its reader at this point.
        detachAbort()
        cancellation.abort()
      },
    }, { highWaterMark })
    return new Response(body, {
      headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache, no-transform' },
    })
  }
}

/**
 * Installs the Phase 0 health endpoint and a continuously refreshed heartbeat snapshot.
 * @param transport - Host transport owned by this plugin.
 */
export function registerHealthChecks(transport: ModelingHostTransport): void {
  const started = performance.now()
  transport.register('modeling.ping', () => Promise.resolve({ message: 'pong' }))
  transport.registerSse('/api/modeling/stream/heartbeat', async (_request, emit, signal) => {
    if (signal.aborted) return
    const send = () => {
      const count = Math.floor((performance.now() - started) / 1000)
      const frame: Result<{ readonly count: number }> = { ok: true, value: { count } }
      emit('heartbeat', frame)
    }
    send()
    await new Promise<void>((resolve) => {
      const timer = setInterval(send, 1000)
      signal.addEventListener('abort', () => {
        clearInterval(timer)
        resolve()
      }, { once: true })
    })
  })
}
