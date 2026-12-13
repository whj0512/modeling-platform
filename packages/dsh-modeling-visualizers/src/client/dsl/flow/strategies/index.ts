/** Dimension-specific read models without reverse conversion or edit handlers. */
import { assertNever } from '@modeling/dsh-modeling-protocol'
import { connections } from './connections.ts'
import { describe } from './types.ts'
import type { Diagram, Model } from './types.ts'
import { interactionDiagram } from './interaction.ts'

/**
 * Maps a validated projection to read-only cells and summaries.
 * @param model - Host projection, including unsaved text changes.
 * @returns graph layout and inspectable element data.
 */
export function importGraphFromJSON(model: Model): Diagram {
  const { forNode, bind } = connections(model)
  switch (model.graph_type) {
    case 'IBD': return {
      nodes: model.components.map(item => ({
        id: item.id, ...item.render_config, width: 80, height: 120, ports: forNode(item.id), shape: item.type + '-node', data: { nodeName: item.name },
        detail: describe(item.type, item.name, { name: item.name, type: item.type, requirementID: item.requirementID }),
      })),
      edges: (model.connects.length ? model.connects : model.connectors).map(({ source, target, interactions }) => ({
        ...bind(source, target), label: interactions.map(item => item.name).join('\n') || 'Connect',
        detail: describe('Connect', source + ' → ' + target, { source, target, interactions }),
      })),
    }
    case 'SC': return {
      nodes: model.nodes.map((item) => {
        const { id, type_name: type, render_config: box, entry_action_list: entry, during_action_list: during,
          exit_action_list: exit, condition, branch_yes, branch_no, params_list, in_list, return_list, script } = item
        const width = type === 'start' ? 30 : 120
        const height = type === 'start' ? 30 : type === 'call' ? 60 : 80
        return {
          id, ports: forNode(id), shape: type + '-node', width, height, x: box.x + (box.width - width) / 2, y: box.y,
          data: { nodeName: id, dynamic: (during ?? []).map(action => action.express),
            normal: [...entry ?? [], ...exit ?? []].map(action => action.express) },
          detail: describe(type, id, { entry, during, exit, condition, branch_yes, branch_no, params_list, in_list, return_list, script }),
        }
      }),
      edges: model.transitions.map(({ id, name, source_node, target_node, condition, loop_times, vertices, sourcePort, targetPort }) => ({
        ...bind(source_node, target_node, id, sourcePort, targetPort), vertices, label: condition,
        detail: describe('Transition', name, { source_node, target_node, condition, loop_times }),
      })),
    }
    case 'UI': return {
      nodes: model.nodes.map(({ id, x, y, name, type, widgets, desc }) => ({
        id, x, y, ports: forNode(id), width: type === 'entry' ? 30 : 120, height: type === 'entry' ? 30 : 80,
        shape: type === 'entry' ? 'start-node' : 'page-node',
        data: { nodeName: name, comment: desc === name ? '' : desc, widgets: (widgets ?? []).map(w => w.name.trim()).filter(Boolean) },
        detail: describe(type, name, { name, widgets }),
      })),
      edges: model.transitions.map(({ name, source_node, target_node, trigger, trigger_type, condition, data_carried }) => ({
        ...bind(source_node, target_node), label: condition,
        detail: describe('Transition', name, { source_node, target_node, trigger, trigger_type, condition, data_carried }),
      })),
    }
    case 'ESD': return interactionDiagram(model)
    default: return assertNever(model)
  }
}
