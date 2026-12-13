/** Tests provenance, geometry and spatial clipping without a browser or network. */
import { describe, expect, it } from 'vitest'
import { edgeStyle, filterOrigin, mergeGraphData, palette } from '../src/client/graph-g6/graph-model.ts'
import { renderData, sameTopology } from '../src/client/graph-g6/graph-render-data.ts'
import { viewportIndex } from '../src/client/graph-g6/graph-viewport.ts'
import { simulate } from '../src/client/graph-g6/force-layout.ts'
import { page } from './graph-fixture.ts'

describe('INV-10 graph projection', () => {
  const graph = page(['a', 'b'], ['explicit', 'inferred', 'both'])
  it('fixes each origin style independently of the input stroke and selection', () => {
    expect(edgeStyle('explicit')).toEqual({ stroke: '#5B8FF9', lineDash: [] })
    expect(edgeStyle('inferred')).toEqual({ stroke: '#F6903D', lineDash: [6, 4] })
    expect(edgeStyle('both')).toEqual({ stroke: '#9661BC', lineDash: [] })
    expect(filterOrigin(graph, 'all')).toHaveLength(3)
    for (const edge of graph.edges) expect(filterOrigin(graph, edge.data.origin)).toEqual([edge])
    expect(palette(graph.nodes)).toEqual(palette([...graph.nodes].reverse()))
    expect(palette(graph.nodes).get('Requirement')).toBe('#539CD6')
  })

  it('retains previous literals and bounds while adding a neighborhood once', () => {
    const other = page(['b', 'c'])
    const merged = mergeGraphData(graph, { ...other, meta: { ...other.meta, truncated: true, propertiesTruncated: true } })
    expect(merged.meta).toMatchObject({ nodeCount: 3, edgeCount: 4, truncated: true, propertiesTruncated: true })
    expect(mergeGraphData(merged, other)).toEqual(merged)
    const data = renderData(merged, 'all')
    expect(sameTopology(data, renderData(merged, 'all'))).toBe(true)
    expect(sameTopology(data, renderData(graph, 'all'))).toBe(false)
    expect(() => renderData({ ...graph, nodes: [] }, 'all')).toThrow()
    expect(() => renderData({ ...graph, nodes: [...graph.nodes, ...graph.nodes] }, 'all')).toThrow()
  })

  it('separates reverse arcs in physical coordinates and retains offscreen anchors on crossing edges', () => {
    const data = renderData(graph, 'all')
    expect(graph.edges.map(edge => (edge.source === 'a' ? 1 : -1) * Number(data.geometry.get(edge.id)?.curveOffset)))
      .toEqual([-64, 0, 64])
    const index = viewportIndex(data, new Map([['a', [-500, -500]], ['b', [500, 500]]]))
    expect(index.select({ minX: -20, minY: -20, maxX: 20, maxY: 20 }).nodes).toEqual(new Set(['a', 'b']))
    expect(index.select({ minX: 300, minY: -400, maxX: 400, maxY: -300 }).edges.size).toBe(0)
  })

  it('preserves dragged coordinates during incremental force layout', () => {
    const job = simulate({ nodes: [{ id: 'a', point: [33, 40] }, { id: 'b' }], edges: [{ source: 'a', target: 'b' }] })
    let result = job.next()
    while (!result.done) result = job.next()
    expect(result.value[0]).toEqual([33, 40])
    expect(result.value[1]?.every(Number.isFinite)).toBe(true)
  })
})
