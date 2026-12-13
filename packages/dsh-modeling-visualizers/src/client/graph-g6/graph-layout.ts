/** Cancelable layout with identical forces under restrictive worker policies. */
import { simulate } from './force-layout.ts'
import type { LayoutInput } from './force-layout.ts'
import type { RenderData } from './graph-render-data.ts'
import type { Point } from './graph-viewport.ts'

declare const __MODELING_GRAPH_WORKER__: string

function layout(input: LayoutInput, signal: AbortSignal): Promise<Point[]> {
  return new Promise((resolve, reject) => {
    let url: string | undefined
    let worker: Worker | undefined
    let frame = 0
    let timeout: ReturnType<typeof setTimeout> | undefined
    const stopWorker = () => {
      clearTimeout(timeout)
      if (worker) {
        worker.onmessage = worker.onerror = worker.onmessageerror = null
        worker.terminate()
        worker = undefined
      }
      if (url) URL.revokeObjectURL(url)
      url = undefined
    }
    const cleanup = () => {
      stopWorker()
      cancelAnimationFrame(frame)
      signal.removeEventListener('abort', abort)
    }
    const abort = () => {
      cleanup()
      reject(new Error('Layout cancelled', { cause: signal.reason }))
    }
    const finish = (points: Point[]) => {
      cleanup()
      if (points.length !== input.nodes.length || points.some(([x, y]) => !Number.isFinite(x) || !Number.isFinite(y))) {
        reject(new Error('Invalid layout coordinates'))
      } else resolve(points)
    }
    const fallback = () => {
      stopWorker()
      const simulation = simulate(input)
      function tick() {
        try {
          const until = performance.now() + 7
          do {
            const next = simulation.next()
            if (next.done) {
              finish(next.value)
              return
            }
          } while (performance.now() < until)
          frame = requestAnimationFrame(tick)
        } catch (error) {
          cleanup()
          reject(new Error('Layout failed', { cause: error }))
        }
      }
      frame = requestAnimationFrame(tick)
    }
    signal.addEventListener('abort', abort, { once: true })
    try {
      url = URL.createObjectURL(new Blob([__MODELING_GRAPH_WORKER__], { type: 'text/javascript' }))
      worker = new Worker(url)
      worker.onmessage = (event: MessageEvent<Point[]>) => { finish(event.data) }
      worker.onerror = (event) => {
        event.preventDefault()
        fallback()
      }
      worker.onmessageerror = fallback
      timeout = setTimeout(fallback, 8000)
      worker.postMessage(input)
    } catch (_error) {
      fallback()
    }
  })
}

/**
 * @param data - graph topology.
 * @param previous - reusable coordinates, including dragged nodes.
 * @param signal - abort on newer data or unmount.
 * @returns positions keyed by RDF IRI.
 */
export async function layoutGraph(data: RenderData, previous: ReadonlyMap<string, Point>, signal: AbortSignal) {
  signal.throwIfAborted()
  const nodes = [...data.nodes.keys()].map((id) => {
    const point = previous.get(id)
    if (point) return { id, point }
    for (const neighbor of data.adjacent.get(id) ?? []) {
      const anchor = previous.get(neighbor)
      if (anchor) return { id, anchor }
    }
    return { id }
  })
  if (nodes.every(node => node.point)) return new Map(nodes.flatMap(({ id, point }) => point ? [[id, point] as const] : []))
  const points = await layout({ nodes, edges: [...data.edges.values()].map(({ source, target }) => ({ source, target })) }, signal)
  return new Map(nodes.map(({ id }, index) => [id, points[index] ?? [0, 0] as Point]))
}
