/** External scenario projection compatible with the sequence diagram importer. */
import type { EsdNode, esdGraphSchema, ibdGraphSchema } from '@modeling/dsh-modeling-protocol'
import type { z } from 'zod'
import { assertNever } from '@modeling/dsh-modeling-protocol'
import { DslReader } from './lexer-utils.ts'
import type { DslName } from './lexer-utils.ts'

type Graph = z.infer<typeof esdGraphSchema>
type Environment = z.infer<typeof ibdGraphSchema>
type Interaction = Graph['interactions'][number]
type Relation = Graph['interactionRelations'][number]
type Statement =
  | { readonly kind: 'atomic'; readonly ref: DslName }
  | { readonly kind: 'alt'; readonly scope: readonly { readonly condition: string | null; readonly children: readonly Statement[] }[] }
  | { readonly kind: 'loop'; readonly condition: string; readonly children: readonly Statement[] }
  | { readonly kind: 'par'; readonly blocks: readonly (readonly Statement[])[] }

function block(reader: DslReader, depth: number): Statement[] {
  if (depth > 64) reader.fail('Scenario nesting exceeds 64 levels')
  reader.expect('{')
  const statements: Statement[] = []
  const body = () => block(reader, depth + 1)
  while (!reader.take('}')) {
    if (reader.keyword('Interaction')) {
      statements.push({ kind: 'atomic', ref: reader.name() })
      reader.expect(';')
    } else if (reader.keyword('if')) {
      const scope: { condition: string | null; children: Statement[] }[] = []
      do {
        scope.push({ condition: reader.condition(), children: body() })
      } while (reader.keyword('elif'))
      if (reader.keyword('else')) scope.push({ condition: null, children: body() })
      statements.push({ kind: 'alt', scope })
    } else if (reader.keyword('while')) {
      statements.push({ kind: 'loop', condition: reader.condition(), children: body() })
    } else {
      const blocks: Statement[][] = []
      do {
        blocks.push(body())
      } while (reader.take('||'))
      statements.push({ kind: 'par', blocks })
    }
  }
  return statements
}

function referenced(statements: readonly Statement[]): DslName[] {
  return statements.flatMap((statement) => {
    switch (statement.kind) {
      case 'atomic': return [statement.ref]
      case 'alt': return statement.scope.flatMap(scope => referenced(scope.children))
      case 'loop': return referenced(statement.children)
      case 'par': return statement.blocks.flatMap(referenced)
      default: return assertNever(statement)
    }
  })
}

function descendants(nodes: readonly EsdNode[]): Interaction[] {
  return nodes.flatMap((node) => {
    switch (node.type) {
      case 'atomic': return [node.data]
      case 'alt': return node.scope.flatMap(scope => descendants(scope.children))
      case 'loop': return descendants(node.children)
      case 'par': return node.blocks.flatMap(descendants)
      default: return assertNever(node)
    }
  })
}

/**
 * Projects ESD statements against the Environment interaction dictionary.
 * @param source - scenario editor text.
 * @param environment - converted feature environment.
 * @returns sequence lifelines, interactions, fragment scopes and the nested tree.
 */
export function convertScenario(source: string, environment: Environment): Graph {
  const reader = new DslReader(source)
  reader.expectKeyword('Scenario')
  const name = reader.name().text
  const statements = block(reader, 0)
  reader.end()
  const definitions = new Map<string, Environment['connectors'][number]['interactions'][number][]>()
  for (const interaction of environment.connectors.flatMap(item => item.interactions)) {
    const existing = definitions.get(interaction.name)
    if (existing === undefined) definitions.set(interaction.name, [interaction])
    else existing.push(interaction)
  }
  const references = referenced(statements)
  const involved = new Set<string>()
  for (const ref of references) {
    const found = definitions.get(ref.text)
    if (found === undefined) return reader.fail('Interaction ' + ref.text + ' is not defined in Environment.dsl', ref.offset)
    if (found.length !== 1) reader.fail('Ambiguous Environment interaction ' + ref.text, ref.offset)
    for (const definition of found) {
      involved.add(definition.sender)
      involved.add(definition.receiver)
    }
  }
  const components = environment.components.filter(item => involved.has(item.id)).map((item, index) => ({
    id: item.id, name: item.name, type: item.type,
    x: 100 + index * 200, y: 100, width: 100, height: Math.max(100, references.length * 80 + 100),
  }))
  const byId = new Map(components.map(component => [component.id, component]))
  const interactions: Interaction[] = []
  const interactionRelations: Relation[] = []
  let nextFragment = 0

  const project = (items: readonly Statement[]): EsdNode[] => items.map((statement): EsdNode => {
    if (statement.kind === 'atomic') {
      const ref = statement.ref
      const item = reader.required(definitions.get(ref.text)?.[0], ref.text, ref.offset)
      const sender = reader.required(byId.get(item.sender), item.sender, ref.offset)
      const receiver = reader.required(byId.get(item.receiver), item.receiver, ref.offset)
      const y = 180 + interactions.length * 80
      const data: Interaction = {
        id: `interaction-${interactions.length}`, name: ref.text, sender, receiver,
        source: { x: sender.x + 50, y }, target: { x: receiver.x + 50, y },
        message: { message: item.message, msgType: item.type, params: [], stereotype: 'base', returnType: '', isReturn: false },
      }
      interactions.push(data)
      return { type: 'atomic', data }
    }

    const id = `fragment-${nextFragment++}`
    const before = interactions.length
    const node: Exclude<EsdNode, { readonly type: 'atomic' }> = statement.kind === 'alt'
      ? { id, type: 'alt', scope: statement.scope.map(branch => ({ condition: branch.condition, children: project(branch.children) })) }
      : statement.kind === 'loop' ? { id, type: 'loop', condition: statement.condition, children: project(statement.children) }
        : { id, type: 'par', blocks: statement.blocks.map(project) }
    const scope = node.type === 'alt' ? node.scope.map(branch => ({ condition: branch.condition, interactions: descendants(branch.children) }))
      : node.type === 'loop' ? [{ condition: node.condition, interactions: descendants(node.children) }]
        : node.blocks.map(descendants)
    interactionRelations.push({
      id, type: node.type, scope, x: 80, y: 140 + before * 80,
      width: Math.max(300, components.length * 200), height: Math.max(80, (interactions.length - before) * 80),
    })
    return node
  })
  const children = project(statements)
  return { id: name, name, graph_type: 'ESD', components, interactions, interactionRelations, children }
}
