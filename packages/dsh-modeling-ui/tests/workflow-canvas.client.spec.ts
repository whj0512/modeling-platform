// @vitest-environment jsdom
/** Covers canvas serialization, palette filtering and deterministic contract feedback. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { skillTreeSnapshotSchema, workflowDefinitionSchema } from '@modeling/dsh-modeling-protocol'
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { en } from '../src/client/locales.ts'
import { ComponentPalette } from '../src/client/workflows/ComponentPalette.tsx'
import { activeSkills, createDraft, createNode, edgeCompatibility, edgeCycles, emptyContract, nestingCycle, replaceNodes } from '../src/client/workflows/graph.ts'

afterEach(cleanup)

describe('Phase 5 Studio canvas', () => {
  it('serializes the dropped subworkflow and its owning ForEach', () => {
    const workflow = { ...createDraft('Child'), status: 'published', version: '1.7.0' } as const
    const child = createNode({ kind: 'subworkflow', workflow })
    const batch = createNode({ kind: 'foreach', label: 'Batch' })
    if (batch.kind !== 'foreach') throw new Error('Unexpected node')
    const graph = replaceNodes(createDraft('Parent'), [{ ...batch, bodyNodeId: child.nodeId }, child])
    const serialized = workflowDefinitionSchema.parse(JSON.parse(JSON.stringify(graph)))
    expect(serialized.nodes[0]).toMatchObject({ bodyNodeId: child.nodeId })
    expect(serialized.subWorkflowRefs).toEqual([{ kind: 'pinned', version: workflow.version, workflowId: workflow.workflowId }])
    expect(nestingCycle(serialized, workflow.workflowId, () => workflow)).toEqual([
      workflow.workflowId, serialized.workflowId, workflow.workflowId,
    ])
    expect(edgeCycles({ ...graph, edges: [{ fromNodeId: batch.nodeId, toNodeId: child.nodeId }] },
      { fromNodeId: child.nodeId, toNodeId: batch.nodeId })).toBe(true)
  })

  it('infers exact mappings and distinguishes partial and conflicting connections', () => {
    const source = { ...emptyContract, outputs: ['data'], params: { data: 'path' } }
    const compatible = { ...emptyContract, inputs: ['data', 'optional?'], params: { data: 'path' } }
    expect(edgeCompatibility(source, compatible)).toEqual({ tone: 'compatible', bindings: { data: 'data' } })
    expect(edgeCompatibility(source, { ...compatible, inputs: ['different'] }).tone).toBe('partial')
    expect(edgeCompatibility(source, { ...compatible, params: { data: 'number' } }).tone).toBe('conflict')
    expect(edgeCompatibility(source, { ...compatible, inputs: ['different'] }, { different: 'data' }).tone).toBe('compatible')
  })

  it('allows palette use only for active installed Skills', () => {
    const entry = { recordSchemaVersion: 1, folderId: 'unfiled', ioContract: emptyContract, securityLevel: 'read-only',
      physicalStatus: 'present', source: null, canDelete: false, customRelations: [], importedAt: '2026-12-11T00:00:00Z' }
    const tree = skillTreeSnapshotSchema.parse({ folders: [], skillMeta: [
      { ...entry, status: 'active', skillName: 'visible', displayName: 'Visible Skill' },
      { ...entry, status: 'archived', skillName: 'retired', displayName: 'Retired Skill' },
      { ...entry, status: 'active', skillName: 'missing', displayName: 'Missing Skill', physicalStatus: 'missing' },
    ] })
    const onAdd = vi.fn()
    render(createElement(ComponentPalette, { tree, items: activeSkills(tree).map(skill => ({ kind: 'skill', skill }) as const),
      hazards: new Map(), t: key => en[key], onAdd }))
    expect(screen.queryByText(/Retired Skill|Missing Skill/)).toBeNull()
    const button = screen.getByRole('button', { name: 'Visible Skill' })
    expect(button.draggable).toBe(true)
    const setData = vi.fn()
    fireEvent.dragStart(button, { dataTransfer: { setData } })
    expect(setData).toHaveBeenCalledWith('application/modeling-node', '0')
    fireEvent.click(button)
    expect(onAdd).toHaveBeenCalledWith(0)
  })
})
