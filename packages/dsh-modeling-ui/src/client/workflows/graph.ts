/** Pure workflow editing, layout, dependency and port projections shared by Studio views. */
import { randomUUID as createId } from '@deepseek-ai/dsh-util-crypto'
import { assertNever, workflowIdSchema } from '@modeling/dsh-modeling-protocol'
import type { SkillIoContract, SkillTreeEntry, SkillTreeSnapshot, WorkflowDefinition, WorkflowEdge, WorkflowId, WorkflowNode, WorkflowRecord, WorkflowReference } from '@modeling/dsh-modeling-protocol'

export type Point = { readonly x: number; readonly y: number }
export type Versions = ReadonlyMap<string, WorkflowDefinition>
export type Control = 'foreach' | 'gate' | 'loop' | 'hitl' | 'merge'
export type PaletteItem =
  | { readonly kind: 'skill'; readonly skill: SkillTreeEntry }
  | { readonly kind: 'subworkflow'; readonly workflow: WorkflowDefinition }
  | { readonly kind: Control; readonly label: string }

export const emptyContract: SkillIoContract = { inputs: [], outputs: [], params: {} }
export const emptyTree: SkillTreeSnapshot = { folders: [], skillMeta: [] }

/** @returns active, installed palette entries from the native catalog. @param tree - native catalog projection. */
export function activeSkills(tree: SkillTreeSnapshot): readonly SkillTreeEntry[] {
  return tree.skillMeta.filter(skill => skill.status === 'active' && skill.physicalStatus === 'present')
}

/** @param label - display name. @returns a fresh graph with a unique catalog identity. */
export function createDraft(label: string): WorkflowDefinition {
  return { recordSchemaVersion: 1, workflowId: workflowIdSchema.parse('workflow-' + createId()), version: 'draft', label,
    status: 'draft', nodes: [], edges: [], subWorkflowRefs: [], exposedContract: emptyContract }
}

/** @param graph - selected version. @param label - clone name. @returns editable independent graph. */
export function cloneDraft(graph: WorkflowDefinition, label: string): WorkflowDefinition {
  return { ...createDraft(label), nodes: graph.nodes, edges: graph.edges, subWorkflowRefs: graph.subWorkflowRefs,
    exposedContract: graph.exposedContract, ...(graph.positions === undefined ? {} : { positions: graph.positions }) }
}

/** @param graph - current graph. @param nodes - replacement node set. @returns graph with synchronized dependency index. */
export function replaceNodes(graph: WorkflowDefinition, nodes: readonly WorkflowNode[]): WorkflowDefinition {
  return { ...graph, nodes, subWorkflowRefs: nodes.flatMap(node => node.kind === 'subworkflow' ? [node.reference] : []) }
}

/** @param item - palette entry. @returns node with initial editable settings. */
export function createNode(item: PaletteItem): WorkflowNode {
  const nodeId = 'node-' + createId()
  if (item.kind === 'skill') return { nodeId, kind: 'skill', label: item.skill.displayName, skillName: item.skill.skillName }
  if (item.kind === 'subworkflow') return {
    nodeId, kind: 'subworkflow', label: item.workflow.label,
    reference: { kind: 'pinned', workflowId: item.workflow.workflowId, version: item.workflow.version },
  }
  const node = { nodeId, label: item.label }
  switch (item.kind) {
    case 'foreach': return { ...node, kind: item.kind, itemsBinding: 'chunks.json#chunks', bodyNodeId: 'unassigned' }
    case 'gate': return { ...node, kind: item.kind, rule: { kind: 'json-expr', artifactRelPath: 'alignment_result.json', expr: 'passed == true' } }
    case 'loop': return { ...node, kind: item.kind, bodyNodeId: 'unassigned', until: { kind: 'exit-code', expectedExitCode: 0 } }
    case 'hitl': return { ...node, kind: item.kind, request: { kind: 'confirm', summary: item.label } }
    case 'merge': return { ...node, kind: item.kind, batchNodeId: 'unassigned' }
    default: return assertNever(item)
  }
}

/**
 * @param records - workflow catalog.
 * @param versions - definitions keyed by ID and version.
 * @param reference - nested dependency.
 * @returns resolved graph.
 */
export function resolveReference(records: readonly WorkflowRecord[], versions: Versions, reference: WorkflowReference) {
  const record = records.find(entry => entry.workflowId === reference.workflowId)
  if (record?.status === 'archived' || record === undefined) return undefined
  const version = reference.kind === 'pinned' ? reference.version : record.latestPublishedVersion
  return version === undefined ? undefined : versions.get(reference.workflowId + '@' + version)
}

/**
 * @param target - workflow to insert.
 * @param owner - edited workflow.
 * @param resolve - selected version lookup.
 * @returns nested cycle path if present.
 */
export function nestingCycle(
  target: WorkflowDefinition, owner: WorkflowId, resolve: (ref: WorkflowReference) => WorkflowDefinition | undefined,
) {
  const active = new Set<WorkflowId>([owner])
  const done = new Set<string>()
  function walk(graph: WorkflowDefinition, path: readonly WorkflowId[]): readonly WorkflowId[] | undefined {
    if (active.has(graph.workflowId)) return [...path, graph.workflowId]
    const key = graph.workflowId + '@' + graph.version
    if (done.has(key)) return undefined
    active.add(graph.workflowId)
    for (const node of graph.nodes) {
      if (node.kind !== 'subworkflow') continue
      if (active.has(node.reference.workflowId)) return [...path, graph.workflowId, node.reference.workflowId]
      const child = resolve(node.reference)
      const cycle = child === undefined ? undefined : walk(child, [...path, graph.workflowId])
      if (cycle !== undefined) return cycle
    }
    active.delete(graph.workflowId)
    done.add(key)
    return undefined
  }
  return walk(target, [owner])
}

/** @param reference - nested dependency. @param current - its resolved contract. @returns whether the observed contract changed. */
export function contractChanged(reference: WorkflowReference, current: SkillIoContract | undefined): boolean {
  if (reference.kind === 'pinned' || reference.expectedContract === undefined || current === undefined) return false
  const contractKey = (contract: SkillIoContract) => JSON.stringify([
    [...contract.inputs].sort(), [...contract.outputs].sort(), Object.entries(contract.params).sort(([a], [b]) => a.localeCompare(b)),
  ])
  return contractKey(reference.expectedContract) !== contractKey(current)
}

/**
 * @param graph - local graph.
 * @param id - port owner.
 * @param skills - available Skill declarations.
 * @param resolve - nested version resolver.
 * @param seen - traversal path for control-owned bodies.
 * @returns node contract.
 */
export function nodeContract(graph: WorkflowDefinition, id: string, skills: readonly SkillTreeEntry[],
  resolve: (ref: WorkflowReference) => WorkflowDefinition | undefined, seen = new Set<string>()): SkillIoContract {
  if (seen.has(id)) return emptyContract
  seen.add(id)
  const node = graph.nodes.find(entry => entry.nodeId === id)
  if (node?.kind === 'skill') return skills.find(skill => skill.skillName === node.skillName)?.ioContract ?? emptyContract
  if (node?.kind === 'subworkflow') return resolve(node.reference)?.exposedContract ?? emptyContract
  if (node?.kind === 'foreach' || node?.kind === 'loop') return nodeContract(graph, node.bodyNodeId, skills, resolve, seen)
  if (node?.kind === 'merge') return { ...emptyContract, inputs: ['relation_delta.json'], outputs: ['requirement_relations.json'] }
  return emptyContract
}

/** @param graph - local graph. @param edge - candidate edge. @returns whether an edge produces a directed cycle. */
export function edgeCycles(graph: WorkflowDefinition, edge: WorkflowEdge): boolean {
  const visited = new Set<string>()
  const walk = (id: string): boolean => {
    if (id === edge.fromNodeId) return true
    if (visited.has(id)) return false
    visited.add(id)
    return graph.edges.some(next => next.fromNodeId === id && walk(next.toNodeId))
  }
  return walk(edge.toNodeId)
}

/**
 * @param source - upstream contract.
 * @param target - downstream contract.
 * @param bindings - authored mappings.
 * @returns tone and exact inferred mappings.
 */
export function edgeCompatibility(source: SkillIoContract, target: SkillIoContract, bindings: NonNullable<WorkflowEdge['bindings']> = {}) {
  const outputs = new Set(source.outputs)
  const mapping = { ...bindings }
  let tone: 'compatible' | 'partial' | 'conflict' = 'compatible'
  for (const [input, output] of Object.entries(bindings)) {
    if (!outputs.has(output) || typesConflict(source, output, target, input)) tone = 'conflict'
  }
  for (const input of target.inputs) {
    const key = input.replace(/\?$/, '')
    const output = Object.hasOwn(mapping, key) ? mapping[key] : outputs.has(key) ? key : undefined
    if (output === undefined && !input.endsWith('?') && tone === 'compatible') tone = 'partial'
    if (output !== undefined) {
      if (typesConflict(source, output, target, key)) tone = 'conflict'
      else mapping[key] = output
    }
  }
  return { tone, bindings: mapping } as const
}

function typesConflict(source: SkillIoContract, output: string, target: SkillIoContract, input: string): boolean {
  const left = source.params[output]
  const right = target.params[input]
  return typeof left === 'string' && typeof right === 'string' && left !== right
}

/** @param graph - canvas graph. @returns nodes arranged by incoming graph depth. */
export function autoPositions(graph: WorkflowDefinition): Readonly<Record<string, Point>> {
  const lanes = new Map<string, number>()
  const rows = new Map<number, number>()
  const active = new Set<string>()
  const owners = new Map(graph.nodes.flatMap(node => node.kind === 'foreach' || node.kind === 'loop' ? [[node.bodyNodeId, node.nodeId] as const] : []))
  function lane(id: string): number {
    const existing = lanes.get(id)
    if (existing !== undefined) return existing
    if (active.has(id)) return 0
    active.add(id)
    const owner = owners.get(id)
    const depth = owner === undefined
      ? Math.max(0, ...graph.edges.filter(edge => edge.toNodeId === id).map(edge => 1 + lane(edge.fromNodeId))) : lane(owner)
    active.delete(id)
    lanes.set(id, depth)
    return depth
  }
  const ordered = graph.nodes.toSorted((a, b) => Number(owners.has(a.nodeId)) - Number(owners.has(b.nodeId)))
  return Object.fromEntries(ordered.map((node) => {
    const column = lane(node.nodeId)
    const row = rows.get(column) ?? 0
    rows.set(column, row + 1)
    return [node.nodeId, { x: 36 + column * 222, y: 50 + row * 110 }]
  }))
}

/** @param edge - directed binding. @returns stable identity for a distinct condition. */
export function edgeId(edge: WorkflowEdge): string {
  return edge.fromNodeId + ':' + edge.toNodeId + ':' + (edge.condition ?? '')
}
