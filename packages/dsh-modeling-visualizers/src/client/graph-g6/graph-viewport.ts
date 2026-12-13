/** Packed spatial index for nodes and arcs. Crossing lines retain their two anchors. */
import type { RenderData } from './graph-render-data.ts'

/** Layout coordinates in graph space. */
export type Point = readonly [number, number]
/** Overscan in screen pixels. */
export const VIEWPORT_BUFFER = 240
type Box = { minX: number; minY: number; maxX: number; maxY: number }
type Entry = Box & { id: string; a: Point; b: Point; pad: number }
type Tree = Box & ({ leaves: Entry[] } | { left: Tree; right: Tree })

function pack(entries: Entry[]): Tree {
  const box = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity }
  for (const item of entries) {
    box.minX = Math.min(box.minX, item.minX)
    box.minY = Math.min(box.minY, item.minY)
    box.maxX = Math.max(box.maxX, item.maxX)
    box.maxY = Math.max(box.maxY, item.maxY)
  }
  if (entries.length <= 16) return { ...box, leaves: entries }
  const axis = box.maxX - box.minX >= box.maxY - box.minY ? 'minX' : 'minY'
  entries.sort((a, b) => a[axis] - b[axis])
  const mid = Math.floor(entries.length / 2)
  return { ...box, left: pack(entries.slice(0, mid)), right: pack(entries.slice(mid)) }
}

function crosses({ a, b, pad }: Entry, box: Box) {
  let low = 0
  let high = 1
  for (const [i, min, max] of [[0, box.minX, box.maxX], [1, box.minY, box.maxY]] as const) {
    const delta = b[i] - a[i]
    if (delta === 0) {
      if (a[i] < min - pad || a[i] > max + pad) return false
      continue
    }
    const start = (min - pad - a[i]) / delta
    const end = (max + pad - a[i]) / delta
    low = Math.max(low, Math.min(start, end))
    high = Math.min(high, Math.max(start, end))
  }
  return low <= high
}

/** @param data - indexed topology. @param positions - latest layout. @returns bounds and viewport selector. */
export function viewportIndex(data: RenderData, positions: ReadonlyMap<string, Point>) {
  const entries: Entry[] = []
  function add(id: string, a: Point, b: Point, pad: number) {
    entries.push({ id, a, b, pad, minX: Math.min(a[0], b[0]) - pad, maxX: Math.max(a[0], b[0]) + pad,
      minY: Math.min(a[1], b[1]) - pad, maxY: Math.max(a[1], b[1]) + pad })
  }
  for (const [id, point] of positions) add(id, point, point, 44)
  for (const [id, edge] of data.edges) {
    const a = positions.get(edge.source)
    const b = positions.get(edge.target)
    const arc = data.geometry.get(id)
    if (a && b && arc) add(id, a, b, 32 + (a === b ? arc.loopDist * 2 : Math.abs(arc.curveOffset)))
  }
  const bounds = pack(entries)
  function select(box: Box) {
    const nodes = new Set<string>()
    const edges = new Set<string>()
    function visit(tree: Tree) {
      if (tree.minX > box.maxX || tree.minY > box.maxY || tree.maxX < box.minX || tree.maxY < box.minY) return
      if ('leaves' in tree) {
        for (const item of tree.leaves) {
          if (!crosses(item, box)) continue
          const edge = data.edges.get(item.id)
          if (edge) {
            edges.add(item.id)
            nodes.add(edge.source).add(edge.target)
          } else nodes.add(item.id)
        }
      } else {
        visit(tree.left)
        visit(tree.right)
      }
    }
    visit(bounds)
    return { nodes, edges }
  }
  return { bounds, select }
}
