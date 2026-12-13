/** Statechart DSL projection with layered placement and reference importer ports. */
import type { scGraphSchema } from '@modeling/dsh-modeling-protocol'
import type { z } from 'zod'
import { declareName, DslReader, resolveName } from './lexer-utils.ts'
import type { DslName } from './lexer-utils.ts'

type Graph = z.infer<typeof scGraphSchema>
type Node = Graph['nodes'][number]
type Link = Graph['transitions'][number]
type NodeData = Pick<Node, 'type_name' | 'entry_action_list' | 'during_action_list' | 'exit_action_list'
  | 'condition' | 'branch_yes' | 'branch_no' | 'params_list' | 'in_list' | 'return_list' | 'script' | 'enable_inverse' | 'inverse_script'>

function readNode(reader: DslReader, keyword: DslName, name: DslName): (ids: ReadonlyMap<string, string>) => NodeData {
  const string = () => reader.string()
  const reference = () => reader.name()
  switch (keyword.text) {
    case 'Start': return () => ({ type_name: 'start' })
    case 'State': {
      const actions = () => reader.list(() => {
        const data = reader.fields({ pre_think: () => reader.integer(), post_think: () => reader.integer(), express: string, type: string })
        return {
          pre_think_time: reader.required(data.pre_think, 'pre_think'), post_think_time: reader.required(data.post_think, 'post_think'),
          express: reader.required(data.express, 'express'), type: reader.required(data.type, 'type'),
        }
      })
      const data = reader.fields({ entry_actions: actions, during_actions: actions, exit_actions: actions })
      return () => ({ type_name: 'state', entry_action_list: data.entry_actions ?? [],
        during_action_list: data.during_actions ?? [], exit_action_list: data.exit_actions ?? [] })
    }
    case 'Condition': {
      const data = reader.fields({ condition: string, yes: reference, no: reference })
      const condition = reader.required(data.condition, 'condition', name.offset)
      return ids => ({ type_name: 'condition', condition,
        branch_yes: data.yes === undefined ? null : resolveName(reader, ids, data.yes),
        branch_no: data.no === undefined ? null : resolveName(reader, ids, data.no) })
    }
    case 'Call': {
      const strings = () => reader.list(string)
      const params = () => reader.list(() => {
        const data = reader.fields({ label: string, value: () => reader.integer() })
        return { label: reader.required(data.label, 'label'), value: reader.required(data.value, 'value') }
      })
      const data = reader.fields({
        params, in: strings, out: strings, script: string, enable_inverse: () => reader.boolean(), inverse_script: string,
      })
      return () => ({ type_name: 'call', params_list: data.params ?? [], in_list: data.in ?? [], return_list: data.out ?? [],
        script: data.script ?? '', enable_inverse: data.enable_inverse ?? false, inverse_script: data.inverse_script ?? '' })
    }
    default: return reader.fail('Expected Start, State, Condition, Call or Transition', keyword.offset)
  }
}

function readTransition(reader: DslReader, name: DslName) {
  const data = reader.fields({
    loop: () => reader.integer(), condition: () => reader.string(), from: () => reader.name(), to: () => reader.name(),
  }, 'loop')
  return {
    from: reader.required(data.from, 'from', name.offset), to: reader.required(data.to, 'to', name.offset),
    condition: data.condition ?? '', loop: data.loop ?? 0,
  }
}

function levelsFor(names: readonly string[], links: readonly Link[], start: readonly string[]) {
  const indegree = new Map(names.map(name => [name, 0]))
  const outgoing = new Map<string, string[]>()
  for (const link of links) {
    const key = link.source_node
    const list = outgoing.get(key)
    if (list === undefined) outgoing.set(key, [link.target_node])
    else list.push(link.target_node)
    indegree.set(link.target_node, (indegree.get(link.target_node) ?? 0) + 1)
  }
  const levels = new Map<string, number>()
  const ordered = [...new Set([...start, ...names])]
  const queue = ordered.filter(name => indegree.get(name) === 0)
  const processed = new Set<string>()
  const visit = (source: string) => {
    processed.add(source)
    const next = (levels.get(source) ?? 0) + 1
    for (const target of outgoing.get(source) ?? []) {
      if (processed.has(target)) continue
      levels.set(target, Math.max(next, levels.get(target) ?? 0))
      const remaining = (indegree.get(target) ?? 0) - 1
      indegree.set(target, remaining)
      if (remaining === 0) queue.push(target)
    }
  }
  for (const source of queue) visit(source)
  // Break unreachable cycles in declaration order while preserving forward ranks.
  let cursor = queue.length
  for (const source of ordered) {
    if (processed.has(source)) continue
    if (start.includes(source)) levels.set(source, 0)
    visit(source)
    while (cursor < queue.length) {
      const next = queue[cursor++]
      if (next !== undefined) visit(next)
    }
  }
  return levels
}

/**
 * Parses a statechart for read-only rendering.
 * @param source - Statechart DSL text.
 * @returns nodes, transitions, actions and layered positions.
 */
export function convertStatechart(source: string): Graph {
  const reader = new DslReader(source)
  reader.expectKeyword('Statechart')
  const name = reader.name().text
  const declarations = new Map<string, ReturnType<typeof readNode>>()
  const links = new Map<string, ReturnType<typeof readTransition>>()
  reader.expect('{')
  while (!reader.take('}')) {
    const keyword = reader.name()
    const label = reader.name()
    if (keyword.text === 'Transition') declareName(reader, links, label, readTransition(reader, label))
    else declareName(reader, declarations, label, readNode(reader, keyword, label))
    reader.expect(';')
  }
  reader.end()
  const ids = new Map([...links.keys()].map(key => [key, 'transition-' + key]))
  const inputs = new Map<string, string[]>()
  const outputs = new Map<string, string[]>()
  const addPort = (ports: Map<string, string[]>, node: string, transition: string): number => {
    const existing = ports.get(node) ?? []
    ports.set(node, existing)
    return existing.push(transition) - 1
  }
  const transitions = [...links].map(([label, link]): Link => {
    resolveName(reader, declarations, link.from)
    resolveName(reader, declarations, link.to)
    const id = 'transition-' + label
    const from = link.from.text
    const to = link.to.text
    const output = addPort(outputs, from, id)
    const input = addPort(inputs, to, id)
    return { id, name: label, desc: label, type_name: 'transition', condition: link.condition, loop_times: link.loop,
      source_node: from, target_node: to, sourcePort: `${from}_bottom_${output}`, targetPort: `${to}_top_${input}`, vertices: [] }
  })
  const nodeData = [...declarations].map(([label, build]) => ({ label, ...build(ids) }))
  const levels = levelsFor([...declarations.keys()], transitions, nodeData.filter(node => node.type_name === 'start').map(node => node.label))
  const rows = new Map<number, number>()
  const nodes = nodeData.map(({ label, ...data }): Node => {
    const level = levels.get(label) ?? 0
    const index = rows.get(level) ?? 0
    rows.set(level, index + 1)
    const render_config = { x: 80 + index * 240, y: 80 + level * 180, width: 160, height: 80 }
    const input = inputs.get(label) ?? []
    const output = outputs.get(label) ?? []
    const ports = { items: [
      ...input.map((_id, order) => ({ group: 'top' as const, id: `${label}_top_${order}` })),
      ...output.map((_id, order) => ({ group: 'bottom' as const, id: `${label}_bottom_${order}` })),
    ] }
    return {
      id: label, name: data.type_name, desc: label, label: data.type_name, ...data, ...render_config, render_config, ports,
      input_transitions: input, output_transitions: output, is_init_node: data.type_name === 'start', is_finish_node: false,
    }
  })
  return { id: name, name, desc: name, graph_type: 'SC', nodes, transitions }
}
