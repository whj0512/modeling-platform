/** Environment DSL projection for the reference IBD importer. */
import type { ibdGraphSchema } from '@modeling/dsh-modeling-protocol'
import type { z } from 'zod'
import { declareName, DslReader, resolveName } from './lexer-utils.ts'
import type { DslName } from './lexer-utils.ts'

type Graph = z.infer<typeof ibdGraphSchema>
type Component = Graph['components'][number]
type Connector = Graph['connectors'][number]
type Interaction = Connector['interactions'][number]
const componentTypes = new Map<string, Component['type']>([
  ['Machine', 'machine'], ['Human', 'human'], ['Device', 'device'], ['Controller', 'controller'],
  ['ControlUnit', 'control-unit'], ['FunctionalModule', 'functional-module'],
])

function connector(reader: DslReader) {
  reader.expectKeyword('from')
  const source = reader.name()
  reader.expectKeyword('to')
  const target = reader.name()
  reader.expect('{')
  const interactions: { name: DslName; message: string; type: Interaction['type'] }[] = []
  while (!reader.take('}')) {
    reader.expectKeyword('Interaction')
    const name = reader.name()
    reader.expect('{')
    const keyword = reader.name()
    if (keyword.text !== 'Signal' && keyword.text !== 'Event') reader.fail('Expected Signal or Event', keyword.offset)
    const type = keyword.text === 'Signal' ? 'signal' : 'event'
    const message = reader.name().text
    reader.take(';')
    reader.expect('}')
    reader.expect(';')
    interactions.push({ name, message, type })
  }
  reader.expect(';')
  return { source, target, interactions }
}

/**
 * Maps declared IBD components and interactions onto deterministic graph geometry.
 * @param source - Environment DSL text.
 * @returns IBD projection.
 */
export function convertEnvironment(source: string): Graph {
  const reader = new DslReader(source)
  const components = new Map<string, Component>()
  const connections: ReturnType<typeof connector>[] = []
  reader.expectKeyword('Environment')
  reader.expect('{')
  while (!reader.take('}')) {
    if (reader.keyword('Connect')) {
      connections.push(connector(reader))
      continue
    }
    const keyword = reader.name()
    const type = componentTypes.get(keyword.text)
    if (type === undefined) return reader.fail('Expected a component or Connect', keyword.offset)
    const name = reader.name()
    reader.expect(';')
    const index = components.size
    declareName(reader, components, name, {
      id: name.text, name: name.text, type,
      render_config: { x: 80 + index % 4 * 240, y: 80 + Math.floor(index / 4) * 220, width: 140, height: 120 },
      ...(type === 'device' ? { ports: [] } : {}),
      ...(type === 'controller' ? { requirementID: '' } : {}),
      ...(type === 'control-unit' ? { ports: [], timer: {}, controlPeriod: 0 } : {}),
    })
  }
  reader.end()
  const connectors = connections.map((connection, index): Connector => {
    const sender = resolveName(reader, components, connection.source).id
    const receiver = resolveName(reader, components, connection.target).id
    return { id: `connect-${index}`, source: sender, target: receiver, interactions: connection.interactions.map(item => ({
      name: item.name.text, type: item.type, message: item.message, sender, receiver,
    })) }
  })
  return { id: 'Environment', desc: '', graph_type: 'IBD', components: [...components.values()], connectors, connects: connectors }
}
