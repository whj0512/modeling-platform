/** Read-only projection of Host graph pages with stable colors and provenance. */
import type { G6Edge, G6GraphRequest, G6GraphResponse, G6Node } from '@modeling/dsh-modeling-protocol'

/** Exact statement membership requested from GraphDB. */
export type Origin = G6GraphRequest['origin']
/** Display policy for relation names. */
export type Labels = 'auto' | 'show' | 'hide'
/** Source colors are independent of selection and theme. */
export const strokes = { explicit: '#5B8FF9', inferred: '#F6903D', both: '#9661BC' }

/** @param origin - statement membership. @returns immutable visual convention for the edge. */
export function edgeStyle(origin: G6Edge['data']['origin']) {
  return { stroke: strokes[origin], lineDash: origin === 'inferred' ? [6, 4] : [] }
}

/** @param nodes - Host nodes with deterministic type colors. @returns one legend entry per type. */
export function palette(nodes: readonly G6Node[]) {
  return new Map(nodes.map(node => [node.data.type, node.style.fill] as const).sort(([a], [b]) => a.localeCompare(b)))
}

/**
 * Preserve loaded neighborhoods and provenance when a later page omits literals.
 * @param base - previous result from this upload.
 * @param page - new neighborhood.
 * @returns deduplicated graph with cumulative truncation flags.
 */
export function mergeGraphData(base: G6GraphResponse, page: G6GraphResponse): G6GraphResponse {
  const nodes = new Map(base.nodes.map(node => [node.id, node]))
  const edges = new Map(base.edges.map(edge => [edge.id, edge]))
  for (const node of page.nodes) {
    const prior = nodes.get(node.id)?.data
    if (!prior) nodes.set(node.id, node)
    else {
      const properties = { ...prior.properties }
      for (const [key, values] of Object.entries(node.data.properties)) {
        const literals = [...properties[key] ?? [], ...values]
        properties[key] = [...new Map(literals.map(value => [JSON.stringify(value), value])).values()]
      }
      const explicitTypes = [...new Set([...prior.explicitTypes, ...node.data.explicitTypes])]
      const inferredTypes = [...new Set([...prior.inferredTypes, ...node.data.inferredTypes])]
      nodes.set(node.id, { ...node, data: {
        ...prior, ...node.data, properties, explicitTypes, inferredTypes,
        rdfTypes: [...new Set([...prior.rdfTypes, ...node.data.rdfTypes])],
        origin: explicitTypes.length && inferredTypes.length ? 'both' : node.data.origin,
        name: node.data.name ?? prior.name, identifier: node.data.identifier ?? prior.identifier,
        description: node.data.description ?? prior.description,
      } })
    }
  }
  for (const edge of page.edges) edges.set(edge.id, edge)
  return { nodes: [...nodes.values()], edges: [...edges.values()], meta: {
    ...base.meta, nodeCount: nodes.size, edgeCount: edges.size,
    truncated: base.meta.truncated || page.meta.truncated,
    propertiesTruncated: base.meta.propertiesTruncated || page.meta.propertiesTruncated,
  } }
}

/** @param graph - loaded pages. @param origin - exact membership. @returns matching statements. */
export function filterOrigin(graph: G6GraphResponse, origin: Origin) {
  return origin === 'all' ? graph.edges : graph.edges.filter(edge => edge.data.origin === origin)
}
