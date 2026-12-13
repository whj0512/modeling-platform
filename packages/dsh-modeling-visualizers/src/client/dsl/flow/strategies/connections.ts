/** BAIC business ports and edge geometry, without transient drag handles. */
import type { EdgeMetadata } from '@antv/x6'
import type { DiagramEdge, Model } from './types.ts'

function square(position: string) {
  return {
    position, markup: [{ tagName: 'rect', selector: 'rect' }],
    attrs: { rect: { width: 10, height: 10, x: -5, y: -5, stroke: '#333', fill: '#fff', strokeWidth: 1, magnet: false } },
  }
}

function circle(position: string, stroke: string, strokeWidth = 1) {
  return { position, attrs: { circle: { r: 4, stroke, strokeWidth, fill: '#fff', magnet: false } } }
}

function conditionPorts() {
  return {
    groups: {
      top: circle('top', '#333'), bottom: circle('bottom', '#333'),
      yes: circle('right', '#52c41a', 2), no: circle('left', '#ff4d4f', 2),
    },
    items: ['top', 'yes', 'no', 'bottom'].map(group => ({ group, id: 'port-' + group })),
  }
}

function ordinaryPorts(kind: Model['graph_type']) {
  const stroke = kind === 'UI' ? '#2563eb' : '#1890ff'
  const groups = kind === 'IBD' ? { in: square('left'), out: square('right') }
    : { in: circle('top', stroke), out: circle('bottom', stroke) }
  const items: { id: string; group: string }[] = []
  return { groups, items }
}

/** Visible X6 terminals owned by a single projected node. */
export type Ports = ReturnType<typeof ordinaryPorts> | ReturnType<typeof conditionPorts>

/**
 * Preserves declared state ports and allocates one free terminal per ordinary endpoint.
 * @param model - validated graph with branch references by transition ID.
 * @returns projection-local port lookup and binding functions.
 */
export function connections(model: Model) {
  const ports = new Map<string, Ports>()
  const conditions = new Map<string, { readonly branch_yes?: string | null | undefined; readonly branch_no?: string | null | undefined }>()
  const boxes = new Map<string, { readonly x: number; readonly y: number }>()
  if (model.graph_type === 'IBD') {
    for (const node of model.components) boxes.set(node.id, node.render_config)
  } else if (model.graph_type === 'SC' || model.graph_type === 'UI') {
    for (const node of model.nodes) boxes.set(node.id, 'render_config' in node ? node.render_config : node)
  }
  const used = new Map<string, Set<string>>()
  function forNode(id: string) {
    let value = ports.get(id)
    if (!value) {
      value = ordinaryPorts(model.graph_type)
      ports.set(id, value)
    }
    return value
  }
  if (model.graph_type === 'SC') {
    for (const node of model.nodes) {
      if (node.type_name === 'condition') {
        conditions.set(node.id, node)
        ports.set(node.id, conditionPorts())
      } else {
        const { items } = forNode(node.id)
        for (const { id, group } of node.ports.items) {
          if (!items.some(item => item.id === id)) items.push({ id, group: group === 'top' ? 'in' : 'out' })
        }
      }
    }
  }
  function allocate(node: string, group: 'in' | 'out', preferred?: string) {
    const { items } = forNode(node)
    const taken = used.get(node) ?? new Set<string>()
    used.set(node, taken)
    const free = items.filter(port => port.group === group && !taken.has(port.id))
    const existing = free.find(port => port.id === preferred) ?? free[0]
    let index = items.filter(port => port.group === group).length
    if (existing) {
      taken.add(existing.id)
      return existing.id
    }
    let id = preferred ?? ''
    while (!id || items.some(port => port.id === id)) id = group + '-' + String(index++)
    items.push({ id, group })
    taken.add(id)
    return id
  }
  function bind(source: string, target: string, transition = '', output?: string, input?: string) {
    const branch = conditions.get(source)
    const sourcePort = branch
      ? branch.branch_no === transition ? 'port-no' : branch.branch_yes === transition ? 'port-yes' : 'port-bottom'
      : allocate(source, 'out', output)
    const targetPort = conditions.has(target) ? 'port-top' : allocate(target, 'in', input)
    const axis = model.graph_type === 'IBD' ? 'x' : 'y'
    const backward = (boxes.get(source)?.[axis] ?? 0) > (boxes.get(target)?.[axis] ?? 0)
    return { source, target, sourcePort, targetPort, backward }
  }
  return { forNode, bind }
}

/**
 * Uses point terminals only on sequence lifelines. All other edges terminate at business ports.
 * @param kind - graph dimension.
 * @param edge - projected terminals and semantic label.
 * @returns X6 edge metadata.
 */
export function edgeConfig(kind: Model['graph_type'], edge: DiagramEdge): EdgeMetadata {
  const { source, target, sourcePort, targetPort, label, vertices = [] } = edge
  const sequence = kind === 'ESD'
  const start = sourcePort === 'port-yes' ? 'right' : sourcePort === 'port-no' ? 'left' : 'bottom'
  // Leave clearance for branch captions and separate the two approaches to the next rank.
  const args = kind === 'IBD' ? {
    startDirections: ['right'], endDirections: ['left'],
    padding: { left: 10, right: 10, top: 10, bottom: edge.backward ? 40 : 10 },
  } : {
    startDirections: [start], endDirections: ['top'],
    ...(start === 'bottom' ? {} : { padding: { left: 30, right: 30, top: start === 'left' ? 40 : 10, bottom: 10 } }),
  }
  return {
    source: typeof source === 'string' ? { cell: 'node:' + source, ...(sourcePort ? { port: sourcePort } : {}) } : source,
    target: typeof target === 'string' ? { cell: 'node:' + target, ...(targetPort ? { port: targetPort } : {}) } : target,
    vertices: [...vertices], zIndex: sequence ? 2000 : -1,
    ...(!sequence ? { router: { name: 'manhattan', args } } : {}),
    ...(!sequence || vertices.length ? { connector: { name: 'rounded', args: { radius: 8 } } } : {}),
    attrs: { line: {
      stroke: '#1890ff', strokeWidth: 2,
      targetMarker: kind === 'IBD' ? null : { name: 'block', width: 12, height: 8 },
      ...(edge.isReturn ? { strokeDasharray: '5 5' } : {}),
    } },
    labels: label ? [{ position: edge.backward && kind !== 'IBD' ? 0.22 : 0.5, attrs: { label: { text: label } } }] : [],
  }
}
