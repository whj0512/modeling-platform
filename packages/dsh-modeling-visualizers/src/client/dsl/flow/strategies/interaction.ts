/** Sequence time axis with space reserved for nested fragment headers and uneven branches. */
import type { EsdNode } from '@modeling/dsh-modeling-protocol'
import { describe } from './types.ts'
import type { Diagram, DiagramEdge, DiagramNode, Model } from './types.ts'

/**
 * Lays out nested messages on participant lifelines.
 * @param model - scenario with resolved Environment references.
 * @returns static actor, object, fragment and message cells.
 */
export function interactionDiagram(model: Extract<Model, { graph_type: 'ESD' }>): Diagram {
  const nodes: DiagramNode[] = []
  const edges: DiagramEdge[] = []
  const left = 60
  const right = (model.components.at(-1)?.x ?? 300) + 150
  let y = 218
  function visit(items: readonly EsdNode[], depth: number) {
    for (const item of items) {
      if (item.type === 'atomic') {
        const { name, sender, receiver, source, target, message } = item.data
        y += 28
        const self = sender.id === receiver.id
        const x = self ? sender.x + sender.width : source.x
        edges.push({
          source: { x, y }, target: { x: self ? x : target.x, y: self ? y + 40 : y },
          vertices: self ? [{ x: x + 40, y }, { x: x + 40, y: y + 40 }] : [],
          label: message.message + '()' + (message.returnType ? ': ' + message.returnType : ''),
          isReturn: message.isReturn, detail: describe('Interaction', name, { sender: sender.name, receiver: receiver.name, ...message }),
        })
        y += self ? 92 : 52
        continue
      }
      const top = y
      const groups = item.type === 'alt' ? item.scope
        : item.type === 'par' ? item.blocks.map(children => ({ children, condition: '' })) : [item]
      const conditions = groups.map(group => group.condition ?? '')
      const dividers: number[] = []
      for (const [index, group] of groups.entries()) {
        if (index > 0) dividers.push(y - top - 28)
        y += 36
        visit(group.children, depth + 1)
        y += 14
      }
      const inset = Math.min(depth * 12, 32)
      nodes.push({
        id: 'fragment:' + item.id, shape: 'seq-fragment-node', x: left + inset, y: top,
        width: right - left - 2 * inset, height: y - top, zIndex: depth,
        data: { nodeName: item.type, conditions, dividers }, detail: describe(item.type, item.id, { conditions }),
      })
      y += 10
    }
  }
  visit(model.children, 0)
  for (const { id, name, x, width, type } of model.components) {
    nodes.push({ id, x, width, height: y - 60, y: 100, shape: type === 'human' ? 'seq-actor-node' : 'seq-object-node',
      zIndex: 1000, data: type === 'human' ? { nodeName: name } : { nodeName: '', className: name }, detail: describe(type, name, { name, type }) })
  }
  return { nodes, edges }
}
