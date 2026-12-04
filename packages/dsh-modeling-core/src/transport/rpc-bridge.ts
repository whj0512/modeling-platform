/** Host transport through the authenticated Harness Connection registries. */
import type { Context } from '@deepseek-ai/cordis'
import type { ConnectionRpcHandler, HostConnectionHandle, PeerScope } from '@deepseek-ai/dsh-client-connection'
import {
  MODELING_ERROR_CODES, MODELING_RPC_ENDPOINTS, MODELING_STREAM_ROUTES,
  failureResultSchema, modelingFailureSchema,
} from '@modeling/dsh-modeling-protocol'
import type { ModelingRpcEndpoint, ModelingRpcRequest, ModelingRpcResult, Result } from '@modeling/dsh-modeling-protocol'

// Host exceptions can carry extra fields that do not belong on the wire.
const businessFailureSchema = modelingFailureSchema.unwrap().strip().readonly()

type SuccessfulValue<Name extends ModelingRpcEndpoint> = Extract<ModelingRpcResult<Name>, { ok: true }>['value']
type Validation<T> = { readonly success: true; readonly data: T }
  | { readonly success: false; readonly error: { readonly issues: readonly { readonly message: string }[] } }
const requests: {
  readonly [Name in ModelingRpcEndpoint]: { readonly request: { safeParse(input: unknown): Validation<ModelingRpcRequest<Name>> } }
} = MODELING_RPC_ENDPOINTS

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

/** One Host-owned RPC namespace and a factory for exact authenticated SSE routes. */
export class ModelingHostTransport {
  private readonly handlers = new Map<string, ConnectionRpcHandler>()

  /**
   * Connects the modeling namespace to the owning Host plugin.
   * @param ctx - plugin Context used as the lifecycle owner.
   * @param connection - Harness authenticated RPC and Fetch registries.
   */
  constructor(private readonly ctx: Context, private readonly connection: Pick<HostConnectionHandle, 'rpc' | 'fetch'>) {}

  /**
   * Attaches the modeling RPC interceptor to the owning scope.
   * @returns a disposer that removes the interceptor.
   */
  mount(): () => Promise<void> {
    return this.ctx.effect(() => this.connection.rpc.intercept('/api', endpoint => endpoint.startsWith('modeling.'),
      async (endpoint, payload, signal, peer) => {
        const handler = this.handlers.get(endpoint)
        return handler === undefined
          ? failure('NOT_FOUND', 'Modeling endpoint unavailable')
          : handler(endpoint, payload, signal, peer)
      }), 'modeling-core: RPC interceptor')
  }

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
    return this.ctx.effect(() => {
      if (this.handlers.has(name)) throw new Error(`Duplicate modeling endpoint: ${name}`)
      this.handlers.set(name, async (_endpoint, payload, signal, peer) => {
        const parsed = requests[name].request.safeParse(payload)
        if (!parsed.success) return failure('INVALID_INPUT', 'Invalid modeling request', parsed.error.issues)
        try {
          signal.throwIfAborted()
          const value = await handler(parsed.data, { signal, peer })
          signal.throwIfAborted()
          return MODELING_RPC_ENDPOINTS[name].response.parse({ ok: true, value })
        } catch (error) {
          const known = businessFailureSchema.safeParse(error)
          if (known.success) return { ok: false, error: known.data }
          if (!signal.aborted) this.ctx.logger.error('Modeling RPC failed', { endpoint: name, error })
          return failure('INTERNAL', 'Modeling request failed')
        }
      })
      return () => { this.handlers.delete(name) }
    }, `modeling-core: RPC endpoint ${name}`)
  }

  /**
   * Installs an exact SSE route and aborts all its active streams on unload.
   * @param path - protocol-owned exact route.
   * @param handler - producer that emits the current snapshot before subsequent events.
   * @returns a disposer for the route and its active producers.
   */
  registerSse(path: StreamPath, handler: StreamHandler): () => Promise<void> {
    return this.ctx.effect(() => {
      const lifetime = new AbortController()
      const dispose = this.connection.fetch.register({
        path,
        methods: ['GET'],
        requestBody: 'buffered',
        fetch: request => Promise.resolve(this.streamResponse(path, handler, request, lifetime.signal)),
      })
      return async () => {
        lifetime.abort()
        await dispose()
      }
    }, `modeling-core: SSE route ${path}`)
  }

  private streamResponse(path: StreamPath, handler: StreamHandler, request: Request, lifetime: AbortSignal): Response {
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
    }, { highWaterMark: 32 })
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
