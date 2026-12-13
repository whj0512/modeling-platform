/** Shared deterministic d3 simulation for worker and incremental fallback. */
import { forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY } from 'd3-force'
import type { Point } from './graph-viewport.ts'

/** Structured clone input. Existing nodes stay pinned when new neighbors arrive. */
export interface LayoutInput {
  readonly nodes: readonly { readonly id: string; readonly point?: Point; readonly anchor?: Point }[]
  readonly edges: readonly { readonly source: string; readonly target: string }[]
}

/** @param input - lightweight layout graph. @returns simulation yielding after every tick. */
export function* simulate(input: LayoutInput): Generator<void, Point[]> {
  const nodes = input.nodes.map(({ id, point, anchor }, i) => {
    const angle = i * 2.399963
    const radius = anchor ? 145 : 66 * Math.sqrt(i)
    return {
      id, x: point?.[0] ?? (anchor?.[0] ?? 0) + Math.cos(angle) * radius,
      y: point?.[1] ?? (anchor?.[1] ?? 0) + Math.sin(angle) * radius,
      fx: point?.[0] ?? null, fy: point?.[1] ?? null,
    }
  })
  const simulation = forceSimulation(nodes).stop()
    .force('link', forceLink<typeof nodes[number], { source: string; target: string }>(input.edges.map(edge => ({ ...edge })))
      .id(node => node.id).distance(185).strength(0.2))
    .force('repel', forceManyBody().strength(-340))
    .force('collide', forceCollide(68))
    .force('x', forceX(0).strength(0.025))
    .force('y', forceY(0).strength(0.025))
  const ticks = nodes.length > 500 ? 80 : 150
  for (let i = 0; i < ticks; i++) {
    simulation.tick()
    yield
  }
  return nodes.map(({ x, y }) => [x, y])
}
