/** DialogMap DSL projection with widget identity and navigation validation. */
import type { uiGraphSchema } from '@modeling/dsh-modeling-protocol'
import type { z } from 'zod'
import { declareName, DslReader, resolveName } from './lexer-utils.ts'
import type { DslName } from './lexer-utils.ts'

type Graph = z.infer<typeof uiGraphSchema>
type Node = Graph['nodes'][number]
type Link = Graph['transitions'][number]
type Widget = NonNullable<Node['widgets']>[number]

function widgets(reader: DslReader, ids: Set<string>): Widget[] {
  const text = () => reader.string()
  const variants = () => reader.list(() => {
    const variant = reader.fields({ variant_id: text, display_text: text, condition: text })
    return { variant_id: reader.required(variant.variant_id, 'variant_id'),
      display_text: reader.required(variant.display_text, 'display_text'), condition: reader.required(variant.condition, 'condition') }
  })
  return reader.list(() => {
    const widget = reader.fields({
      widget_id: text, type: text, name: text, action: text, action_type: text,
      target: () => reader.keyword('null') ? null : reader.string(), condition: text, display_variants: variants,
    })
    const id = reader.required(widget.widget_id, 'widget_id')
    if (ids.has(id)) reader.fail('Duplicate widget_id ' + id)
    ids.add(id)
    return {
      id, widget_id: id, type: reader.required(widget.type, 'type'), name: reader.required(widget.name, 'name'),
      action: reader.required(widget.action, 'action'), action_type: reader.required(widget.action_type, 'action_type'),
      target: reader.required(widget.target, 'target'), condition: widget.condition ?? '', display_variants: widget.display_variants ?? [],
    }
  })
}

function transition(reader: DslReader, name: DslName) {
  const text = () => reader.string()
  const data = reader.fields({
    trigger: text, trigger_type: text, from: () => reader.name(), to: () => reader.name(),
    condition: text, data_carried: () => reader.list(text),
  })
  return {
    id: 'transition-' + name.text, name: name.text, desc: name.text, condition: data.condition ?? '',
    trigger: reader.required(data.trigger, 'trigger', name.offset), trigger_type: reader.required(data.trigger_type, 'trigger_type', name.offset),
    from: reader.required(data.from, 'from', name.offset), to: reader.required(data.to, 'to', name.offset),
    data_carried: data.data_carried ?? [],
  }
}

function layout(entry: string, pages: readonly string[], links: readonly Link[]) {
  const neighbors = new Map<string, string[]>()
  for (const link of links) {
    const targets = neighbors.get(link.source_node) ?? []
    neighbors.set(link.source_node, targets)
    targets.push(link.target_node)
  }
  const levels = new Map([[entry, 0]])
  const queue = [entry]
  let deepest = 0
  for (const name of queue) {
    const next = (levels.get(name) ?? 0) + 1
    for (const target of neighbors.get(name) ?? []) {
      if (levels.has(target)) continue
      levels.set(target, next)
      deepest = Math.max(deepest, next)
      queue.push(target)
    }
  }
  for (const name of pages) if (!levels.has(name)) levels.set(name, deepest + 1)
  const rows = new Map<number, number>()
  return new Map([...levels].map(([name, level]) => {
    const row = rows.get(level) ?? 0
    rows.set(level, row + 1)
    return [name, { x: 80 + level * 360, y: 80 + row * 240 }] as const
  }))
}

/**
 * Builds a UI graph with deterministic BFS coordinates.
 * @param source - DialogMap DSL text.
 * @returns entry, pages, widgets and transitions.
 */
export function convertDialogMap(source: string): Graph {
  const reader = new DslReader(source)
  reader.expectKeyword('DialogMap')
  const name = reader.name().text
  reader.expect('{')
  reader.expectKeyword('Entry')
  const entry = reader.name()
  reader.expect(';')
  const pages = new Map<string, Widget[] | null>([[entry.text, null]])
  const links = new Map<string, ReturnType<typeof transition>>()
  const widgetIds = new Set<string>()
  while (!reader.take('}')) {
    const kind = reader.name()
    const label = reader.name()
    if (kind.text === 'Page') {
      const data = reader.fields({ widgets: () => widgets(reader, widgetIds) })
      declareName(reader, pages, label, data.widgets ?? [])
    } else if (kind.text === 'Transition') {
      declareName(reader, links, label, transition(reader, label))
    } else {
      reader.fail('Expected Page or Transition', kind.offset)
    }
    reader.expect(';')
  }
  reader.end()
  const transitions = [...links.values()].map(({ from, to, ...link }): Link => {
    resolveName(reader, pages, from)
    resolveName(reader, pages, to)
    return { ...link, source_node: from.text, target_node: to.text }
  })
  const positions = layout(entry.text, [...pages.keys()], transitions)
  const nodes = [...pages].map(([label, content]): Node => {
    const coordinates = positions.get(label) ?? { x: 80, y: 80 }
    const data = { id: label, name: label, desc: label, ...coordinates }
    return content === null ? { ...data, type: 'entry', type_name: 'entry', width: 140, height: 60 }
      : { ...data, type: 'page', type_name: 'page', width: 320, height: Math.max(120, 80 + content.length * 32), widgets: content }
  })
  return { id: name, name, desc: '', graph_type: 'UI', entry_node: entry.text, nodes, transitions }
}
