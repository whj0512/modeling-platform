/** Controlled React Flow canvas for authoring and read-only dependency inspection. */
import { Background, Controls, Handle, MarkerType, Position, ReactFlow } from '@xyflow/react'
import type { Edge, Node, NodeProps, ReactFlowInstance, XYPosition } from '@xyflow/react'
import type { WorkflowDefinition, WorkflowEdge, WorkflowNode } from '@modeling/dsh-modeling-protocol'
import { useMemo, useRef, useState } from 'react'

import { LockIcon, WorkflowIcon } from '../skills/SkillIcons.tsx'
import type { Locale } from '../workflow-copy.ts'
import { autoPositions, edgeId } from './graph.ts'

type Tone = 'compatible' | 'partial' | 'conflict'
type FlowNode = Node<{
  label: string
  kind: string
  nodeKind: WorkflowNode['kind']
  annotation?: string
  body: boolean
  open?: { label: string; run: () => void }
}, 'workflow'>
interface WorkflowCanvasProps {
  readonly graph: WorkflowDefinition
  readonly t: Locale
  readonly selectedNode: string | undefined
  readonly selectedEdge: string | undefined
  readonly annotations: ReadonlyMap<string, string>
  readonly errors: ReadonlySet<string>
  readonly onSelect: (node?: string, edge?: string) => void
  readonly onOpen: (node: WorkflowNode) => void
  readonly classify: (edge: WorkflowEdge) => Tone
  readonly edit?: {
    readonly move: (id: string, position: XYPosition) => void
    readonly connect: (from: string, to: string) => void
    readonly drop: (index: number, position: XYPosition, owner?: string) => void
  }
}
const kindLabels = {
  skill: 'studioSkill', subworkflow: 'studioSubworkflow', foreach: 'studioForEach', gate: 'studioGate',
  loop: 'studioLoop', hitl: 'studioHitl', merge: 'studioMerge',
} as const

function CanvasNode({ data, isConnectable }: NodeProps<FlowNode>) {
  return <>
    <Handle type="target" position={Position.Left} isConnectable={isConnectable && !data.body}
      {...(data.body ? { className: 'modeling-studio-body-handle' } : {})} />
    <div className="modeling-studio-node-content" data-kind={data.nodeKind} data-body={data.body}
      onDoubleClick={data.open === undefined ? undefined : (event) => {
        event.stopPropagation()
        data.open?.run()
      }}>
      <span className="modeling-studio-node-head">
        {data.nodeKind === 'subworkflow' && <WorkflowIcon size={12} />}
        {data.nodeKind === 'hitl' && <LockIcon size={12} />}
        <span className="modeling-studio-node-kind">{data.kind}</span>
      </span>
      <strong>{data.label}</strong>
      {data.annotation !== undefined && <small>{data.annotation}</small>}
      {data.open !== undefined && <button className="modeling-studio-node-open nodrag" type="button" onClick={(event) => {
        event.stopPropagation()
        data.open?.run()
      }}>{data.open.label}</button>}
    </div>
    {!data.body && <Handle type="source" position={Position.Right} isConnectable={isConnectable} />}
  </>
}
const nodeTypes = { workflow: CanvasNode }
const edgeColors = {
  compatible: 'var(--modeling-studio-green)', partial: 'var(--modeling-studio-yellow)', conflict: 'var(--modeling-studio-red)',
}
const invisibleEdgeId = 'body:'

/**
 * @param props - current graph, editor actions and derived visual diagnostics.
 * @returns positioned interactive topology.
 */
export function WorkflowCanvas({
  graph, t, selectedNode, selectedEdge, annotations, errors, edit, onSelect, onOpen, classify,
}: WorkflowCanvasProps) {
  const flow = useRef<ReactFlowInstance<FlowNode>>()
  const [moving, setMoving] = useState<Record<string, XYPosition>>({})
  const defaults = useMemo(() => autoPositions(graph), [graph.nodes, graph.edges, graph])
  const owners = new Map(graph.nodes.flatMap(node =>
    node.kind === 'foreach' || node.kind === 'loop' ? [[node.bodyNodeId, node.nodeId] as const] : []))
  const nodes = graph.nodes.map<FlowNode>((node) => {
    const annotation = annotations.get(node.nodeId)
    return {
      id: node.nodeId, type: 'workflow', position: moving[node.nodeId] ?? graph.positions?.[node.nodeId] ?? defaults[node.nodeId] ?? { x: 0, y: 0 },
      selected: node.nodeId === selectedNode, className: 'modeling-studio-node' + (errors.has(node.nodeId) ? ' modeling-studio-node-error' : ''),
      data: {
        label: node.label, kind: t(kindLabels[node.kind]), nodeKind: node.kind, body: owners.has(node.nodeId),
        ...(annotation === undefined ? {} : { annotation }),
        ...(node.kind === 'subworkflow' ? { open: { label: t('studioOpen'), run: () => { onOpen(node) } } } : {}),
      },
    }
  })
  const edges: Edge[] = graph.edges.map((edge) => {
    const id = edgeId(edge)
    const tone = classify(edge)
    const stroke = edgeColors[tone]
    return {
      id, source: edge.fromNodeId, target: edge.toNodeId, selected: selectedEdge === id,
      style: { stroke, strokeWidth: selectedEdge === id ? 3 : 2, ...(tone === 'partial' ? { strokeDasharray: '5 4' } : {}) },
      markerEnd: { type: MarkerType.ArrowClosed, color: stroke },
      ...(edge.condition === undefined ? {} : { label: t(edge.condition === 'approve' ? 'studioApprove'
        : edge.condition === 'reject' ? 'studioReject' : edge.condition === 'loop' ? 'studioRepair'
          : edge.condition === 'block' || edge.condition === 'blocked' ? 'studioBlock' : 'studioPass') }),
    }
  })
  for (const [body, owner] of owners) if (graph.nodes.some(node => node.nodeId === body)) {
    edges.push({ id: invisibleEdgeId + body, source: owner, target: body, selectable: false, focusable: false,
      style: { stroke: 'var(--modeling-studio-line)', strokeDasharray: '3 4' }, label: t('studioBody') })
  }
  return <div className="modeling-studio-canvas" onDragOver={edit === undefined ? undefined : (event) => {
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
  }} onDrop={edit === undefined ? undefined : (event) => {
    event.preventDefault()
    const raw = event.dataTransfer.getData('application/modeling-node')
    if (raw === '' || flow.current === undefined) return
    const owner = event.target instanceof Element ? event.target.closest('.react-flow__node')?.getAttribute('data-id') ?? undefined : undefined
    edit.drop(Number(raw), flow.current.screenToFlowPosition({ x: event.clientX, y: event.clientY }), owner)
  }}>
    <ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} deleteKeyCode={null}
      onInit={(instance) => { flow.current = instance }} fitView fitViewOptions={{ maxZoom: 1.15 }} minZoom={0.1} maxZoom={2}
      zoomOnDoubleClick={false}
      nodesDraggable={edit !== undefined} nodesConnectable={edit !== undefined}
      onPaneClick={() => { onSelect() }}
      onNodeClick={(_event, node) => { onSelect(node.id) }}
      onNodeDoubleClick={(_event, item) => {
        const node = graph.nodes.find(value => value.nodeId === item.id)
        if (node !== undefined) onOpen(node)
      }}
      onEdgeClick={(_event, edge) => { if (!edge.id.startsWith(invisibleEdgeId)) onSelect(undefined, edge.id) }}
      onConnect={({ source, target }) => { edit?.connect(source, target) }}
      onNodesChange={(changes) => {
        if (edit === undefined) return
        for (const change of changes) {
          if (change.type === 'position' && change.position !== undefined) {
            const position = change.position
            if (change.dragging === true) setMoving(current => ({ ...current, [change.id]: position }))
            else { edit.move(change.id, position); setMoving({}) }
          }
        }
      }}
      ariaLabelConfig={{ 'controls.ariaLabel': t('studioControls'), 'controls.zoomIn.ariaLabel': t('studioZoomIn'),
        'controls.zoomOut.ariaLabel': t('studioZoomOut'), 'controls.fitView.ariaLabel': t('studioFit') }}>
      <Background gap={20} size={1.2} />
      <Controls showInteractive={false} />
    </ReactFlow>
  </div>
}
