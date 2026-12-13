// @vitest-environment jsdom
/** Checks Root Session scope confirmation and independent failure actions. */
import { Context } from '@deepseek-ai/cordis'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { sessionPendingHitlSchema, workflowRunCheckpointSchema } from '@modeling/dsh-modeling-protocol'
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

// The Harness web shell seeds ui-primitives as a prebuilt platform singleton via PLATFORM_MODULES.
vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({ FileTypeIcon: () => null }))

import { BatchProgressTable } from '../src/client/chat/BatchProgressTable.tsx'
import { ModelingWorkflowToolView } from '../src/client/chat/ModelingWorkflowToolView.tsx'
import { HitlComposerPanel } from '../src/client/hitl/HitlComposerPanel.tsx'
import { en } from '../src/client/locales.ts'
import { ModelingClientTransport } from '../src/client/transport/client.ts'
import type { Locale } from '../src/client/workflow-copy.ts'
import { registerWorkflowUi } from '../src/client/workflow-ui.tsx'

const t: Locale = key => en[key]
const now = '2026-12-05T00:00:00.000Z'

afterEach(cleanup)

describe('Phase 4 workflow UI', () => {
  it('replays the frozen Tool result when the durable run has been removed', async () => {
    const call = vi.fn(() => Promise.reject(new Error('Run removed')))
    const transport = new ModelingClientTransport({ rpc: { call } })
    const openFile = vi.fn()
    render(createElement(ModelingWorkflowToolView, {
      phase: 'result', sessionId: 'session-test', callId: 'call-test', transport, t, openFile,
      openChild: () => {}, openTopology: () => {}, useResource: () => ({ status: 'none' as const, value: undefined, failure: undefined }),
      block: { isError: false, content: [{ type: 'text', text: JSON.stringify({
        runId: 'run-test', workflowName: 'Frozen workflow', workflowVersion: '1.0.0', outcome: 'succeeded',
        stageSummary: [{ stagePath: 'wf-1/extract', status: 'succeeded' }], gateSummary: [], deliverables: ['chunks.json'],
      }) }] },
    }))
    await waitFor(() => { expect(call).toHaveBeenCalledTimes(1) })
    expect(screen.getByText('Frozen workflow')).toBeDefined()
    fireEvent.click(screen.getByRole('button', { name: 'Collaboration' }))
    expect(screen.getByText('wf-1/extract · Passed')).toBeDefined()
    fireEvent.click(screen.getByRole('button', { name: 'chunks.json' }))
    expect(openFile).toHaveBeenCalledWith('chunks.json')
  })

  it('requires separate confirmation and sends the exact root approval scope', async () => {
    const request = sessionPendingHitlSchema.parse({
      runId: 'run-test', request: {
        gateId: 'gate-test', stagePath: 'wf-3/upload', createdAt: now, kind: 'graphdb-auth',
        scopeDetail: {
          kind: 'graphdb-auth', scope: {
            repoUrl: 'http://localhost:7200', repoId: 'isolated', allowedOps: ['append-abox'],
            forbiddenOps: ['run-inference', 'clear-repo', 'overwrite-schema'],
          },
        },
      },
    })
    const call = vi.fn((_path: string, method: string) => {
      if (method === 'modeling.graph.listRepositories') {
        return Promise.resolve({
          ok: true as const,
          value: {
            repoUrl: 'http://localhost:7200', reachable: true,
            repositories: [{ id: 'isolated', title: '', readable: true, writable: true }],
          },
        })
      }
      return Promise.reject(new Error('Fixture rejected request'))
    })
    const native = new ModelingClientTransport({ rpc: { call } })
    render(createElement(HitlComposerPanel, { matched: request, transport: native, t, inspectPath: () => {} }))
    await waitFor(() => { expect(screen.getByText(/Connected/)).toBeDefined() })
    expect(screen.getAllByText('isolated').length).toBeGreaterThan(0)
    expect(screen.getByText('Run inference · Clear repository · Overwrite schema')).toBeDefined()
    const approve = screen.getByRole<HTMLButtonElement>('button', { name: 'Approve' })
    expect(approve.disabled).toBe(true)
    fireEvent.click(screen.getByRole('checkbox'))
    expect(approve.disabled).toBe(false)
    fireEvent.change(screen.getByLabelText(en.workflowNote), { target: { value: 'Reviewed exact scope' } })
    fireEvent.click(approve)
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe(en.workflowRequestFailed) })
    expect(call).toHaveBeenCalledWith('/api', 'modeling.workflows.resolveHitl', {
      runId: 'run-test', gateId: 'gate-test', decision: 'approved',
      confirmedScope: request.request.scopeDetail, note: 'Reviewed exact scope',
    }, undefined)
  })

  it('offers retry only for the failed item of a settled batch', () => {
    const run = workflowRunCheckpointSchema.parse({
      recordSchemaVersion: 1, runId: 'run-test', sessionId: 'session-test', parentToolCallId: 'call-test',
      projectId: 'project-test', workflowId: 'wf-e2e', workflowVersion: '1.0.0', status: 'failed',
      rootArgs: {}, stages: { 'wf-e2e/features': { status: 'failed', attempts: 1, batchItems: {
        first: { status: 'succeeded', attempts: 1 }, second: { status: 'failed', attempts: 1 },
      } } }, dialogueTurns: [], gateResults: [], deliverables: [], updatedAt: now,
    })
    const retry = vi.fn()
    render(createElement(BatchProgressTable, { run, t, onRetry: retry }))
    expect(screen.getAllByRole('button', { name: 'Retry item' })).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Retry item' }))
    expect(retry).toHaveBeenCalledWith('wf-e2e/features', 'second')
  })

  it('opens continuable subagent conversations in the right sidebar with Harness-valid URI mode', async () => {
    const ctx = new Context()
    const openResource = vi.fn()
    let openChild: ((child: string, parent: string) => void) | undefined
    ctx.reflect.provide('locale', { bind: () => t })
    ctx.reflect.provide('resources', { register: () => () => {} })
    ctx.reflect.provide('sessions', {})
    ctx.reflect.provide('sidebarRight', { openResource })
    ctx.reflect.provide('slots', {
      inject: (_slot: string, install: () => () => void) => install(),
      register: (options: { readonly name: string; readonly inject?: () => Record<string, unknown> }) => {
        if (options.name === 'tool.call.toolview' && options.inject !== undefined) {
          const injected = options.inject()
          if (typeof injected.openChild === 'function') {
            openChild = injected.openChild as (child: string, parent: string) => void
          }
        }
        return () => {}
      },
    })
    const fiber = ctx.plugin((scope) => {
      registerWorkflowUi(scope, new ModelingClientTransport({ rpc: { call: () => Promise.resolve({ ok: true, value: {} }) } }))
    })
    await fiber.await()
    expect(openChild).toBeTypeOf('function')
    openChild?.('child/1', 'root-session')
    expect(openResource).toHaveBeenCalledWith(
      'dsh-resource://subagentchat/session/child%2F1?parent=root-session&mode=continuable',
      { kind: 'subagentchat', preferNewPane: true },
    )
    await fiber.dispose()
  })
})
