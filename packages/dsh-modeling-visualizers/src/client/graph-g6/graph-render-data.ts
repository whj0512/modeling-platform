/** Validates graph topology and assigns independent arcs, including reverse links and loops. */
import type { G6Edge, G6GraphResponse } from '@modeling/dsh-modeling-protocol'
import { filterOrigin } from './graph-model.ts'
import type { Origin } from './graph-model.ts'
import type { Point } from './graph-viewport.ts'

const placements = ['top', 'top-right', 'right', 'right-bottom', 'bottom', 'bottom-left', 'left', 'left-top'] as const

/** @param edges - visible statements. @returns signed offsets in each edge's own direction. */
export function parallelEdgeGeometry(edges: readonly G6Edge[]) {
  const groups = new Map<string, G6Edge[]>()
  for (const edge of edges) {
    const key = JSON.stringify([edge.source, edge.target].sort())
    const group = groups.get(key) ?? []
    group.push(edge)
    groups.set(key, group)
  }
  const result = new Map<string, { type: string; curveOffset: number; loopDist: number; loopPlacement: typeof placements[number] }>()
  for (const group of groups.values()) {
    group.forEach(({ id, source, target }, i) => {
      const offset = (i - (group.length - 1) / 2) * 64
      result.set(id, {
        type: group.length > 1 ? 'quadratic' : 'line',
        curveOffset: source < target ? offset : -offset,
        loopPlacement: placements[i % placements.length] ?? 'top', loopDist: 52 + Math.floor(i / placements.length) * 28,
      })
    })
  }
  return result
}

/** @param graph - validated response. @param origin - statement filter. @returns index for drawing and focus. */
export function renderData(graph: G6GraphResponse, origin: Origin) {
  const nodes = new Map(graph.nodes.map(node => [node.id, node]))
  const links = filterOrigin(graph, origin)
  const edges = new Map(links.map(edge => [edge.id, edge]))
  if (nodes.size !== graph.nodes.length || edges.size !== links.length || nodes.has('')) throw new Error('Invalid node or edge ID')
  const adjacent = new Map<string, Set<string>>()
  for (const { id, source, target } of links) {
    if (!id || nodes.has(id) || !nodes.has(source) || !nodes.has(target)) throw new Error('Invalid graph edge')
    adjacent.set(id, new Set([source, target]))
    for (const endpoint of [source, target]) {
      const ids = adjacent.get(endpoint) ?? new Set<string>()
      ids.add(id).add(endpoint === source ? target : source)
      adjacent.set(endpoint, ids)
    }
  }
  return { nodes, edges, adjacent, geometry: parallelEdgeGeometry(links), large: nodes.size > 500 || edges.size > 2000 }
}

/** Indexed and checked graph for one revision. */
export type RenderData = ReturnType<typeof renderData>

/**
 * Move crowded labels along their own curves, keeping badges clear of nearby labels.
 * @param data - topology with signed parallel offsets.
 * @param positions - node centers.
 * @returns normalized positions for G6 labels and badges.
 */
export function labelPositions(data: RenderData, positions: ReadonlyMap<string, Point>) {
  const placements = new Map<string, number>()
  // Only the small-graph automatic label mode needs collision checks.
  if (data.edges.size > 120) return placements
  const centers: Point[] = []
  for (const [id, edge] of data.edges) {
    const a = positions.get(edge.source)
    const b = positions.get(edge.target)
    if (!a || !b || a === b) continue
    const dx = b[0] - a[0]
    const dy = b[1] - a[1]
    const length = Math.max(1, Math.hypot(dx, dy))
    const bend = data.geometry.get(id)?.curveOffset ?? 0
    let best = -1
    let chosen: Point = a
    for (const ratio of [0.5, 0.32, 0.68, 0.2, 0.8]) {
      const t = ratio + (0.5 - ratio) * Math.min(1, 44 / length)
      const offset = (2 * t * (1 - t) * bend + (dx < 0 ? -11 : 11)) / length
      const x = a[0] + t * dx + offset * dy
      const y = a[1] + t * dy - offset * dx
      let clearance = Math.min(t, 1 - t) * length - 22
      for (const point of centers) clearance = Math.min(clearance, Math.hypot(point[0] - x, point[1] - y))
      if (clearance > best) {
        best = clearance
        chosen = [x, y]
        placements.set(id, ratio)
      }
      if (best >= 56) break
    }
    centers.push(chosen)
  }
  return placements
}

/** @param a - previous revision. @param b - next revision. @returns whether existing coordinates are reusable. */
export function sameTopology(a: RenderData | undefined, b: RenderData) {
  if (!a || a.nodes.size !== b.nodes.size || a.edges.size !== b.edges.size) return false
  for (const id of b.nodes.keys()) if (!a.nodes.has(id)) return false
  for (const [id, edge] of b.edges) {
    const before = a.edges.get(id)
    if (before?.source !== edge.source || before.target !== edge.target) return false
  }
  return true
}
