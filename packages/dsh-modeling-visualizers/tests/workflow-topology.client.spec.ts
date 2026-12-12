// @vitest-environment jsdom
/** Exercises live status updates and frozen-version ForEach drilldown in the resource tab. */
import type { UseResource } from '@deepseek-ai/dsh-client-resources/client'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { workflowDefinitionSchema, workflowRunCheckpointSchema } from '@modeling/dsh-modeling-protocol'
import { ModelingClientTransport } from '@modeling/dsh-modeling-ui/client/transport'
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { en } from '../src/client/locales.ts'
import { WorkflowRunTopoTab } from '../src/client/tabs/WorkflowRunTopoTab.tsx'

afterEach(cleanup)

describe('Phase 5 run topology', () => {
  it('highlights the current batch and opens the exact frozen child version', async () => {
    const contract = { inputs: [], outputs: [], params: {} }
    const graph = { recordSchemaVersion: 1, version: '1.0.0', status: 'published', exposedContract: contract, edges: [], subWorkflowRefs: [] }
    const root = workflowDefinitionSchema.parse({ ...graph, workflowId: 'root', label: 'Root', nodes: [
      { nodeId: 'batch', label: 'Batch', kind: 'foreach', itemsBinding: 'items', bodyNodeId: 'child' },
      { nodeId: 'child', label: 'Child', kind: 'subworkflow', reference: { kind: 'follow-latest', workflowId: 'child' } },
    ] })
    const child = workflowDefinitionSchema.parse({ ...graph, workflowId: 'child', label: 'Child', version: '1.1.0', nodes: [
      { nodeId: 'review', label: 'Review output', kind: 'hitl', request: { kind: 'confirm', summary: 'Review output' } },
    ] })
    const call = vi.fn((_namespace: string, _name: string, payload: unknown) => Promise.resolve({
      ok: true as const,
      value: typeof payload === 'object' && payload !== null && 'workflowId' in payload && payload.workflowId === 'child' ? child : root,
    }))
    const transport = new ModelingClientTransport({ rpc: { call } })
    const signal = new AbortController().signal
    const copy: Readonly<Record<string, string>> = en
    const t = (key: string) => copy[key] ?? key
    const useTabInfo = () => ({ tab: { contentId: 'dsh-resource://modeling/workflow-run/run-test', signal } })
    const raw = {
      recordSchemaVersion: 1, runId: 'run-test', sessionId: 'session-test', parentToolCallId: 'tool-test', projectId: 'project-test',
      workflowId: 'root', workflowVersion: '1.0.0', rootArgs: {}, dialogueTurns: [], gateResults: [], deliverables: [],
      status: 'running', resolvedVersions: { 'child@follow-latest': '1.1.0' }, updatedAt: '2026-12-11T00:00:00Z',
      stages: { 'root/batch': { status: 'running', attempts: 1, batchItems: { feature: { status: 'running', attempts: 1 } } } },
    }
    const live = workflowRunCheckpointSchema.parse(raw)
    const tab = (run: typeof live) => createElement(WorkflowRunTopoTab, {
      useTabInfo, transport, t, useResource: vi.fn<UseResource>().mockReturnValue({ status: 'live', value: run, failure: undefined }),
    })
    const view = render(tab(live))
    expect((await screen.findByText('Batch')).closest('[data-status]')?.getAttribute('data-status')).toBe('running')
    fireEvent.click(screen.getByRole('button', { name: 'Child →' }))
    expect((await screen.findByText('Review output')).closest('[data-status]')?.getAttribute('data-status')).toBe('pending')
    expect(call).toHaveBeenLastCalledWith('/api', 'modeling.workflows.getVersion', { workflowId: 'child', version: '1.1.0' }, expect.any(AbortSignal))
    const done = workflowRunCheckpointSchema.parse({ ...raw, status: 'succeeded', stages: {
      ...raw.stages, 'root/batch/[feature]/child/child/review': { status: 'succeeded', attempts: 1 },
    } })
    view.rerender(tab(done))
    expect(screen.getByText('Review output').closest('[data-status]')?.getAttribute('data-status')).toBe('succeeded')
  })
})
