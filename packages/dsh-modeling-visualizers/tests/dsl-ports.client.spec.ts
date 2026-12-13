/** Regression tests for BAIC terminal allocation and routing across all four diagrams. */
import { describe, expect, it } from 'vitest'
import { importGraphFromJSON } from '../src/client/dsl/flow/strategies/index.ts'
import { edgeConfig } from '../src/client/dsl/flow/strategies/connections.ts'
import type { Diagram } from '../src/client/dsl/flow/strategies/types.ts'

const box = { x: 100, y: 100, width: 140, height: 120 }
const node = { ...box, name: 'A', id: 'A', desc: '' }
const transition = { id: 'go', name: 'go', desc: '', source_node: 'A', target_node: 'B', condition: 'ready' }

function configs(diagram: Diagram, kind: Parameters<typeof edgeConfig>[0]) {
  return diagram.edges.map(edge => edgeConfig(kind, edge))
}

describe('INV-10 BAIC read-only edge rules', () => {
  it('uses separate square ports for parallel connects without arrowheads', () => {
    const link = { id: 'link', source: 'A', target: 'B', interactions: [] }
    const links = [link, { ...link, id: 'second' }]
    const diagram = importGraphFromJSON({ graph_type: 'IBD', id: 'env', desc: '', connects: links, connectors: links,
      components: ['A', 'B'].map(id => ({ id, name: id, type: 'machine', render_config: box })) })
    expect(diagram.nodes[0]?.ports).toMatchObject({
      groups: { out: { position: 'right', attrs: { rect: { width: 10, magnet: false } } }, in: { position: 'left' } },
      items: [{ id: 'out-0' }, { id: 'out-1' }],
    })
    expect(configs(diagram, 'IBD')[1]).toMatchObject({
      source: { cell: 'node:A', port: 'out-1' }, target: { cell: 'node:B', port: 'in-1' },
      attrs: { line: { targetMarker: null } }, router: { name: 'manhattan' },
    })
  })

  it('maps branches by transition ID even in reverse order and keeps supplied bend points', () => {
    const common = { ...node, render_config: box, ports: { items: [] }, label: 'state', is_init_node: false,
      is_finish_node: false, input_transitions: [], output_transitions: [] }
    const diagram = importGraphFromJSON({ ...node, graph_type: 'SC', nodes: [
      { ...common, type_name: 'condition', branch_yes: 'yes', branch_no: 'no' },
      { ...common, type_name: 'state', id: 'B', ports: { items: [{ id: 't', group: 'top' }, { id: 'u', group: 'top' }] } },
    ], transitions: ['no', 'yes'].map(id => ({ ...transition, id, type_name: 'transition', loop_times: 0,
      sourcePort: 'ignored', targetPort: 'u', vertices: [{ x: 40, y: 70 }] })) })
    expect(diagram.nodes[0]?.ports?.groups).toMatchObject({
      yes: { position: 'right', attrs: { circle: { stroke: '#52c41a' } } },
      no: { position: 'left', attrs: { circle: { stroke: '#ff4d4f' } } },
    })
    expect(configs(diagram, 'SC')).toMatchObject([
      { source: { port: 'port-no' }, target: { port: 'u' }, vertices: [{ x: 40, y: 70 }] },
      { source: { port: 'port-yes' }, target: { port: 't' }, labels: [{ attrs: { label: { text: 'ready' } } }] },
    ])
  })

  it('routes entry to page through bottom and top circular ports', () => {
    const diagram = importGraphFromJSON({ ...node, graph_type: 'UI', entry_node: 'A', nodes: [
      { ...node, type: 'entry', type_name: 'entry' }, { ...node, id: 'B', type: 'page', type_name: 'page' },
    ], transitions: [{ ...transition, trigger: 'tap', trigger_type: 'click', data_carried: [] }] })
    expect(diagram.nodes[1]).toMatchObject({ width: 120, height: 80, ports: { groups: {
      in: { position: 'top', attrs: { circle: { stroke: '#2563eb' } } }, out: { position: 'bottom' },
    } } })
    expect(configs(diagram, 'UI')[0]).toMatchObject({ source: { port: 'out-0' }, target: { port: 'in-0' },
      attrs: { line: { targetMarker: { name: 'block', width: 12, height: 8 } } } })
  })

  it('anchors self messages on the right with a forty-pixel loop and no node router', () => {
    const sender = { ...node, type: 'machine' as const }
    const data = { ...node, sender, receiver: sender, source: box, target: box, message: {
      message: 'get', params: [], stereotype: 'base' as const, returnType: 'int', msgType: 'event' as const, isReturn: true,
    } }
    const diagram = importGraphFromJSON({ ...node, graph_type: 'ESD', components: [sender], interactions: [data],
      interactionRelations: [], children: [{ type: 'atomic', data }] })
    const edge = configs(diagram, 'ESD')[0]
    expect(edge).toMatchObject({ source: { x: 240 }, target: { x: 240 },
      vertices: [{ x: 280 }, { x: 280 }], attrs: { line: { strokeDasharray: '5 5' } },
      labels: [{ attrs: { label: { text: 'get(): int' } } }] })
    expect(edge).not.toHaveProperty('router')
  })
})
