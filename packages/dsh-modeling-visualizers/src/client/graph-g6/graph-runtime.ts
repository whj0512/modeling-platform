/** Owns one G6 canvas, its layout jobs, interaction state and resize/paint lifecycle. */
import { CanvasEvent, EdgeEvent, Graph, GraphEvent, NodeEvent } from '@antv/g6'
import type { EdgeData, IPointerEvent, NodeData } from '@antv/g6'
import type { G6GraphResponse } from '@modeling/dsh-modeling-protocol'
import { graphOptions, resizeGraph } from './g6-graph-options.ts'
import { canvasPainter } from './graph-canvas-painter.ts'
import { layoutGraph } from './graph-layout.ts'
import { edgeStyle } from './graph-model.ts'
import type { Labels, Origin } from './graph-model.ts'
import { labelPositions, renderData, sameTopology } from './graph-render-data.ts'
import type { RenderData } from './graph-render-data.ts'
import { VIEWPORT_BUFFER, viewportIndex } from './graph-viewport.ts'
import type { Point } from './graph-viewport.ts'
import { LatestTaskQueue } from './latest-task-queue.ts'

/** User interaction and measured graph state. */
export interface GraphEvents {
  readonly select: (id: string | null) => void
  readonly expand: (id: string) => void
  readonly count: (nodes: number, edges: number) => void
  readonly error: (error: unknown) => void
}

/** One React revision, coalesced before writing to G6. */
export interface GraphView {
  readonly inferenceBadge: string
  readonly graph: G6GraphResponse
  readonly labels: Labels
  readonly origin: Origin
  readonly selected: string | null
  readonly expanding: string | null
  readonly focus: { readonly id: string } | null
  readonly fit: number
}

function eventId(event: IPointerEvent) {
  return 'id' in event.target && typeof event.target.id === 'string' ? event.target.id : null
}

function coordinates([x, y]: Iterable<number>): Point {
  if (x === undefined || y === undefined) throw new Error('Missing G6 coordinates')
  return [x, y]
}

/**
 * @param el - measured canvas container.
 * @param ring - overlay outside G6's managed DOM.
 * @param events - current interaction callbacks.
 * @returns update and disposal controls, private to one mounted canvas.
 */
export function mountGraph(el: HTMLElement, ring: HTMLElement, events: GraphEvents) {
  const graph = new Graph(graphOptions(el))
  const queue = new LatestTaskQueue(draw, fail)
  const painter = canvasPainter(graph, overlay)
  let view: GraphView | undefined
  let data: RenderData | undefined
  let positions = new Map<string, Point>()
  let index: ReturnType<typeof viewportIndex> | undefined
  let layout: AbortController | undefined
  let disposed = false
  let dragging = false
  let resize = true
  let fit = true
  let focus: string | undefined
  let frame = 0
  let navigating = false
  let lastCount = ''

  function fail(error: unknown) {
    if (!disposed) events.error(error)
  }

  function overlay() {
    const point = view?.expanding && positions.get(view.expanding)
    ring.hidden = !point
    if (!point) return
    const [x, y] = coordinates(graph.getViewportByCanvas([...point]))
    ring.style.left = String(x) + 'px'
    ring.style.top = String(y) + 'px'
    ring.style.width = String(44 * graph.getZoom() + 12) + 'px'
  }

  function schedule() {
    if (frame || disposed) return
    frame = requestAnimationFrame(() => {
      frame = 0
      queue.request()
    })
  }

  function drag(event: IPointerEvent) {
    const id = eventId(event)
    if (id && positions.has(id)) {
      positions.set(id, coordinates(graph.getElementPosition(id)))
    }
    painter.request()
  }

  function states(id: string) {
    const selected = view?.selected
    if (id === selected) return ['active']
    return selected && data?.adjacent.get(selected)?.has(id) ? ['neighborActive'] : []
  }

  async function navigate(tree: ReturnType<typeof viewportIndex>) {
    const { minX, minY, maxX, maxY } = tree.bounds
    const point = focus && positions.get(focus)
    if (!point && !fit) return
    const center: Point = point || [(minX + maxX) / 2, (minY + maxY) / 2]
    const scale = point ? 1 : Math.min(1, Math.max(0.0001, Math.min(
      (el.clientWidth - 112) / Math.max(1, maxX - minX), (el.clientHeight - 112) / Math.max(1, maxY - minY),
    )))
    focus = undefined
    fit = false
    navigating = true
    try {
      await graph.zoomTo(scale, false)
      if (disposed) return
      const [x, y] = coordinates(graph.getViewportByCanvas([...center]))
      await graph.translateBy([el.clientWidth / 2 - x, el.clientHeight / 2 - y], false)
    } finally {
      navigating = false
    }
  }

  const interrupted = () => disposed || dragging || !index

  async function draw() {
    if (!view || !data || !index || dragging || !el.clientWidth || !el.clientHeight) return
    if (!graph.rendered) await graph.render()
    if (interrupted()) return
    if (resize) {
      resize = false
      resizeGraph(graph, el)
    }
    await navigate(index)
    if (interrupted()) return
    const [minX, minY] = coordinates(graph.getCanvasByViewport([-VIEWPORT_BUFFER, -VIEWPORT_BUFFER]))
    const [maxX, maxY] = coordinates(graph.getCanvasByViewport([el.clientWidth + VIEWPORT_BUFFER, el.clientHeight + VIEWPORT_BUFFER]))
    const visible = data.large ? index.select({ minX, minY, maxX, maxY }) : undefined
    const showLabels = view.labels === 'show' || (view.labels === 'auto' && data.edges.size <= 120)
    const placements = showLabels ? labelPositions(data, positions) : undefined
    const nodes: NodeData[] = []
    const edges: EdgeData[] = []
    const labelFill = getComputedStyle(el).color
    const background = getComputedStyle(el.closest('.modeling-g6') ?? el).backgroundColor
    for (const id of visible?.nodes ?? data.nodes.keys()) {
      const node = data.nodes.get(id)
      const point = positions.get(id)
      if (!node || !point) continue
      nodes.push({ id, type: node.type, states: states(id), style: {
        ...node.style, x: point[0], y: point[1], cursor: 'grab', labelFill,
        labelBackground: true, labelBackgroundFill: background, labelPadding: 2,
        label: !data.large || graph.getZoom() >= 0.65 || id === view.selected,
      } })
    }
    for (const id of visible?.edges ?? data.edges.keys()) {
      const edge = data.edges.get(id)
      const geometry = data.geometry.get(id)
      if (!edge || !geometry) continue
      const { type, ...arc } = geometry
      edges.push({ id, type, source: edge.source, target: edge.target, states: states(id), style: {
        ...edge.style, ...edgeStyle(edge.data.origin), ...arc, label: showLabels, labelFill,
        labelFontSize: 12, labelAutoRotate: true, labelOffsetY: -11, labelPlacement: placements?.get(id) ?? 0.5, cursor: 'pointer',
        labelBackground: true, labelBackgroundFill: background, labelPadding: 1,
        badge: edge.data.origin === 'inferred' && showLabels, badgeText: view.inferenceBadge,
        badgePlacement: 'suffix', badgeOffsetX: 9, badgeOffsetY: -11, badgeFontSize: 10,
        badgeBackgroundFill: '#F6903D', badgeFill: '#321800',
      } })
    }
    // G6 setData diffs by ID and patches only changed elements.
    graph.setData({ nodes, edges })
    await graph.draw()
    if (interrupted()) return
    painter.request()
    const count = String(nodes.length) + '/' + String(edges.length)
    if (lastCount !== count) {
      lastCount = count
      events.count(nodes.length, edges.length)
    }
  }

  const observer = new ResizeObserver(() => {
    resize = true
    schedule()
  })
  observer.observe(el)
  graph.on(NodeEvent.CLICK, (event: IPointerEvent) => { events.select(eventId(event)) })
  graph.on(EdgeEvent.CLICK, (event: IPointerEvent) => { events.select(eventId(event)) })
  graph.on(CanvasEvent.CLICK, () => { events.select(null) })
  graph.on(NodeEvent.DBLCLICK, (event: IPointerEvent) => {
    const id = eventId(event)
    if (id) events.expand(id)
  })
  graph.on(GraphEvent.AFTER_DRAW, painter.request)
  graph.on(GraphEvent.AFTER_TRANSFORM, () => {
    painter.request()
    if (!navigating && data?.large) schedule()
  })
  graph.on(NodeEvent.DRAG_START, () => { dragging = true })
  graph.on(NodeEvent.DRAG, drag)
  graph.on(NodeEvent.DRAG_END, (event: IPointerEvent) => {
    drag(event)
    dragging = false
    if (data && index) index = viewportIndex(data, positions)
    schedule()
  })

  function update(next: GraphView) {
    const changed = view?.graph !== next.graph || view.origin !== next.origin
    if (view && !changed && view.selected === next.selected && view.focus === next.focus && view.labels === next.labels
      && view.expanding === next.expanding && view.fit === next.fit && view.inferenceBadge === next.inferenceBadge) return
    if (view?.fit !== next.fit) {
      fit = true
      focus = undefined
    }
    if (next.focus && next.focus !== view?.focus) focus = next.focus.id
    view = next
    painter.request()
    if (!changed) {
      schedule()
      return
    }
    const current = renderData(next.graph, next.origin)
    const reuse = index && sameTopology(data, current)
    data = current
    if (reuse) {
      schedule()
      return
    }
    layout?.abort()
    index = undefined
    layout = new AbortController()
    const { signal } = layout
    void layoutGraph(current, positions, signal).then((result) => {
      if (signal.aborted) return
      for (const [id, point] of positions) if (result.has(id)) result.set(id, point)
      positions = result
      index = viewportIndex(current, positions)
      schedule()
    }).catch((error: unknown) => {
      if (!signal.aborted) fail(error)
    })
  }

  function destroy() {
    disposed = true
    layout?.abort()
    observer.disconnect()
    cancelAnimationFrame(frame)
    painter.dispose()
    queue.dispose()
    graph.destroy()
    positions.clear()
  }
  return { update, destroy }
}
