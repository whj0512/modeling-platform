/** Verifies that each diagram carries its full inspectable domain data. */
import { describe, expect, it } from 'vitest'
import { importGraphFromJSON } from '../src/client/dsl/flow/strategies/index.ts'

const geometry = { x: 10, y: 20, width: 120, height: 80 }
const human = { id: 'user', name: 'User', type: 'human' as const }
const machine = { id: 'device', name: 'Device', type: 'machine' as const }
const link = { id: 'link', source: human.id, target: machine.id, interactions: [{
  sender: human.id, receiver: machine.id, name: 'Notify', type: 'event' as const, message: 'Open',
}] }

describe('INV-10 read-only projections', () => {
  it('maps environment entities and interactions once', () => {
    const diagram = importGraphFromJSON({
      graph_type: 'IBD', desc: '', id: 'Env', connectors: [link], connects: [link],
      components: [human, machine].map(item => ({ ...item, render_config: geometry })),
    })
    expect(diagram.nodes.map(node => node.shape)).toEqual(['human-node', 'machine-node'])
    expect(diagram.edges).toHaveLength(1)
    expect(diagram.edges[0]?.detail.summary).toContain('Open')
  })

  it('reserves distinct nested scopes and exposes both participants and messages', () => {
    const sender = { ...human, ...geometry }
    const receiver = { ...machine, ...geometry, x: 290 }
    const message = {
      id: 'msg', name: 'Notify', sender, receiver, source: { x: 70, y: 180 }, target: { x: 350, y: 180 },
      message: { message: 'Open', params: [], stereotype: 'base' as const, returnType: '', msgType: 'event' as const, isReturn: false },
    }
    const diagram = importGraphFromJSON({
      graph_type: 'ESD', name: 'Visit', id: 'Visit', components: [sender, receiver], interactions: [message],
      interactionRelations: [], children: [{ type: 'alt', id: 'a', scope: [
        { condition: 'valid', children: [{ type: 'loop', condition: 'active', id: 'b', children: [{ type: 'atomic', data: message }] }] },
        { condition: null, children: [] },
      ] }],
    })
    expect(diagram.nodes.map(node => node.shape)).toEqual(['seq-fragment-node', 'seq-fragment-node', 'seq-actor-node', 'seq-object-node'])
    expect(diagram.nodes[0]?.y).toBeGreaterThan(diagram.nodes[1]?.y ?? 0)
    expect(diagram.nodes[1]?.data.conditions).toEqual(['valid', ''])
    expect(diagram.edges[0]?.detail.summary).toContain('User')
    expect(diagram.edges[0]?.detail.summary).toContain('Open')
  })

  it('projects state actions and page widget properties', () => {
    const action = { pre_think_time: 0, post_think_time: 0, express: 'tick', type: 'action' }
    const common = { id: 'main', name: 'Main', desc: 'Main', ...geometry }
    const state = importGraphFromJSON({ graph_type: 'SC', ...common, transitions: [], nodes: [{
      ...common, type_name: 'state', label: 'state', render_config: geometry, ports: { items: [] },
      is_init_node: false, is_finish_node: false, input_transitions: [], output_transitions: [], during_action_list: [action],
      exit_action_list: [{ ...action, express: 'stop' }],
    }] })
    expect(state.nodes[0]?.data.dynamic).toEqual(['tick'])
    expect(state.nodes[0]?.detail.summary).toContain('stop')
    const page = importGraphFromJSON({ graph_type: 'UI', ...common, entry_node: 'start', transitions: [], nodes: [{
      ...common, type_name: 'page', type: 'page', widgets: [{
        id: 'a', widget_id: 'a', type: 'button', name: 'Apply', action: 'submit', target: null, condition: '', action_type: '', display_variants: [],
      }],
    }] })
    expect(page.nodes[0]?.data.widgets).toEqual(['Apply'])
    expect(page.nodes[0]?.detail.summary).toContain('submit')
  })
})
