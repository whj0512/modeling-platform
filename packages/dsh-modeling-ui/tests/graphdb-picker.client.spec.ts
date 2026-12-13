// @vitest-environment jsdom
/** Verifies GraphDB server probing (default localhost:7200), manual editing, and inline repository creation. */
import { Context } from '@deepseek-ai/cordis'
import type { InputTriggerPick } from '@deepseek-ai/dsh-client-ui-input-trigger/client'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { promptTemplateSpecSchema, sessionPendingHitlSchema } from '@modeling/dsh-modeling-protocol'
import { createElement, useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({ FileTypeIcon: () => null }))

import { GraphdbDestinationPicker } from '../src/client/graphdb/GraphdbDestinationPicker.tsx'
import { HitlComposerPanel } from '../src/client/hitl/HitlComposerPanel.tsx'
import { en } from '../src/client/locales.ts'
import { SessionUiStore } from '../src/client/store/session-ui.ts'
import { ScenarioSlotBar } from '../src/client/templates/ScenarioSlotBar.tsx'
import type { ScenarioSlotBarProps } from '../src/client/templates/ScenarioSlotBar.tsx'
import { ModelingClientTransport } from '../src/client/transport/client.ts'
import type { Locale } from '../src/client/workflow-copy.ts'

const t: Locale = key => en[key]
const now = '2026-12-05T00:00:00.000Z'

afterEach(cleanup)

function PickerHarness({ transport, initialUrl = '', initialRepo = '' }: {
  readonly transport: ModelingClientTransport
  readonly initialUrl?: string
  readonly initialRepo?: string
}) {
  const [repoUrl, setRepoUrl] = useState(initialUrl)
  const [repoId, setRepoId] = useState(initialRepo)
  return createElement('div', null,
    createElement(GraphdbDestinationPicker, {
      repoUrl, repoId, transport, t, onRepoUrlChange: setRepoUrl, onRepoIdChange: setRepoId,
    }),
    createElement('output', { 'data-testid': 'selected' }, `${repoUrl}|${repoId}`),
  )
}

describe('GraphdbDestinationPicker, HitlComposerPanel and ScenarioSlotBar integration', () => {
  it('defaults to probing localhost:7200, lets users switch servers and create a new repository', async () => {
    type RepoItem = { readonly id: string; readonly title: string; readonly readable: boolean; readonly writable: boolean }
    const reposByServer = new Map<string, RepoItem[]>([
      ['http://localhost:7200', [{ id: 'requirement', title: 'Default', readable: true, writable: true }]],
      ['http://10.1.2.3:7200', [{ id: 'remote_repo', title: '', readable: true, writable: true }]],
    ])
    const call = vi.fn((_path: string, method: string, rawPayload: unknown) => {
      const payload = (rawPayload ?? {}) as Record<string, unknown>
      if (method === 'modeling.graph.listRepositories') {
        const repoUrl = String(payload.repoUrl)
        const repositories = reposByServer.get(repoUrl) ?? []
        return Promise.resolve({ ok: true as const, value: { repoUrl, reachable: true, repositories } })
      }
      if (method === 'modeling.graph.createRepository') {
        const repoUrl = String(payload.repoUrl)
        const repoId = String(payload.repoId)
        const title = typeof payload.title === 'string' ? payload.title : ''
        const list = reposByServer.get(repoUrl) ?? []
        reposByServer.set(repoUrl, [...list, { id: repoId, title, readable: true, writable: true }])
        return Promise.resolve({
          ok: true as const, value: { repoUrl, repoId, title, created: true, schemaInitialized: true },
        })
      }
      return Promise.reject(new Error('Unexpected RPC ' + method))
    })
    const transport = new ModelingClientTransport({ rpc: { call } })

    render(createElement(PickerHarness, { transport }))

    await waitFor(() => {
      expect(screen.getByTestId('selected').textContent).toBe('http://localhost:7200|requirement')
    })
    expect(call).toHaveBeenCalledWith(
      '/api', 'modeling.graph.listRepositories', { repoUrl: 'http://localhost:7200' }, expect.any(AbortSignal),
    )

    // Change service URL and probe remote server
    const urlInput = screen.getByLabelText(new RegExp(en.scenarioRepoUrl))
    fireEvent.change(urlInput, { target: { value: 'http://10.1.2.3:7200' } })
    fireEvent.click(screen.getByRole('button', { name: en.graphdbProbe }))
    await waitFor(() => {
      expect(call).toHaveBeenCalledWith(
        '/api', 'modeling.graph.listRepositories', { repoUrl: 'http://10.1.2.3:7200' }, expect.any(AbortSignal),
      )
    })

    // Create a new repository on the remote server
    fireEvent.click(screen.getByRole('button', { name: en.graphdbNewRepo }))
    fireEvent.change(screen.getByLabelText(new RegExp(en.graphdbNewRepoId)), { target: { value: 'car_models_v2' } })
    fireEvent.change(screen.getByLabelText(en.graphdbNewRepoTitle), { target: { value: 'Car Models' } })
    fireEvent.click(screen.getByRole('button', { name: en.graphdbCreateSubmit }))

    await waitFor(() => {
      expect(screen.getByTestId('selected').textContent).toBe('http://10.1.2.3:7200|car_models_v2')
    })
    expect(call).toHaveBeenCalledWith('/api', 'modeling.graph.createRepository', {
      repoUrl: 'http://10.1.2.3:7200', repoId: 'car_models_v2', title: 'Car Models', initializeSchema: true,
    }, expect.any(AbortSignal))
  })

  it('resets HITL confirmation when GraphDB destination changes and submits the edited target', async () => {
    const request = sessionPendingHitlSchema.parse({
      runId: 'run-wf3', request: {
        gateId: 'gate-upload', stagePath: 'wf-3/authorize-upload', createdAt: now, kind: 'graphdb-auth',
        scopeDetail: {
          kind: 'graphdb-auth', scope: {
            repoUrl: 'http://localhost:7200', repoId: 'requirement', allowedOps: ['append-abox'],
            forbiddenOps: ['clear-repo', 'overwrite-schema', 'run-inference'],
          },
        },
      },
    })
    const call = vi.fn((_path: string, method: string, rawPayload: unknown) => {
      const payload = (rawPayload ?? {}) as Record<string, unknown>
      if (method === 'modeling.graph.listRepositories') {
        return Promise.resolve({
          ok: true as const,
          value: {
            repoUrl: String(payload.repoUrl), reachable: true,
            repositories: [
              { id: 'requirement', title: '', readable: true, writable: true },
              { id: 'alt_repo', title: 'Alternative', readable: true, writable: true },
            ],
          },
        })
      }
      if (method === 'modeling.workflows.resolveHitl') {
        return Promise.resolve({ ok: true as const, value: {} })
      }
      return Promise.reject(new Error('Unexpected RPC ' + method))
    })
    const transport = new ModelingClientTransport({ rpc: { call } })
    render(createElement(HitlComposerPanel, { matched: request, transport, t, inspectPath: () => {} }))

    await waitFor(() => { expect(screen.getByText(/Connected · 2 repositories/)).toBeDefined() })
    const confirmBox = screen.getByLabelText<HTMLInputElement>(en.scenarioConfirm)
    const approveBtn = screen.getByRole<HTMLButtonElement>('button', { name: en.workflowApprove })

    fireEvent.click(confirmBox)
    expect(confirmBox.checked).toBe(true)
    expect(approveBtn.disabled).toBe(false)

    // Switch repository -> confirmation must reset!
    fireEvent.change(screen.getByLabelText(new RegExp(en.scenarioRepoId)), { target: { value: 'alt_repo' } })
    expect(confirmBox.checked).toBe(false)
    expect(approveBtn.disabled).toBe(true)

    // Also edit URL manually
    fireEvent.change(screen.getByLabelText(new RegExp(en.scenarioRepoUrl)), { target: { value: 'http://192.168.1.9:7200/' } })
    fireEvent.click(confirmBox)
    expect(approveBtn.disabled).toBe(false)
    fireEvent.click(approveBtn)

    await waitFor(() => {
      expect(call).toHaveBeenCalledWith('/api', 'modeling.workflows.resolveHitl', {
        runId: 'run-wf3', gateId: 'gate-upload', decision: 'approved',
        confirmedScope: {
          kind: 'graphdb-auth',
          scope: {
            repoUrl: 'http://192.168.1.9:7200', repoId: 'alt_repo',
            allowedOps: ['append-abox'], forbiddenOps: ['clear-repo', 'overwrite-schema', 'run-inference'],
          },
        },
      }, undefined)
    })
  })

  it('mounts GraphdbDestinationPicker in ScenarioSlotBar for /wf-3 and submits the selected repository', async () => {
    const sessionId = 'session-wf3' as InputTriggerPick['session']['sessionId']
    const ctx = new Context()
    const scope = ctx.plugin(() => {})
    const store = new SessionUiStore(() => scope.ctx)
    const wf3Template = promptTemplateSpecSchema.parse({
      recordSchemaVersion: 1, source: 'workflow', templateId: 'wf-3', slashName: 'wf-3', label: '本体关系管理',
      aliases: [], targetKind: 'workflow', targetId: 'wf-3', autoContextBindings: ['workspace-root', 'graphdb-config'],
      userSlots: [
        { key: 'repoUrl', label: 'GraphDB 地址', type: 'text', required: true },
        { key: 'repoId', label: '仓库 ID', type: 'text', required: true },
      ],
      immutableGuardrails: ['Keep original read-only'], expectedArtifacts: ['relations-json'], promptBodyTemplate: 'Run wf-3',
    })
    store.openTemplateDraft(sessionId, wf3Template)

    const call = vi.fn((_path: string, method: string, rawPayload: unknown) => {
      const payload = (rawPayload ?? {}) as Record<string, unknown>
      if (method === 'modeling.templates.resolveAutoContext') {
        return Promise.resolve({
          ok: true as const,
          value: {
            workspaceRoot: '/workspace/demo', workspaceName: 'demo', chunksStatus: 'ready', featureCount: 1,
            features: [], files: [], graphdbStatus: 'never-synced',
            graphdbConfig: { repoUrl: 'http://localhost:7200', repoId: 'requirement' },
          },
        })
      }
      if (method === 'modeling.graph.listRepositories') {
        return Promise.resolve({
          ok: true as const,
          value: {
            repoUrl: String(payload.repoUrl), reachable: true,
            repositories: [
              { id: 'requirement', title: '', readable: true, writable: true },
              { id: 'project_b', title: 'Project B', readable: true, writable: true },
            ],
          },
        })
      }
      if (method === 'modeling.templates.compileAndPreparePrompt') {
        return Promise.resolve({ ok: true as const, value: { prompt: 'Compiled /wf-3 prompt', warnings: [] } })
      }
      return Promise.reject(new Error('Unexpected RPC ' + method))
    })
    const transport = new ModelingClientTransport({ rpc: { call } })
    const insertText = vi.fn(() => true)
    const submit = vi.fn()
    const controller = new AbortController()
    const sessionList = {
      subscribe: () => () => {},
      getSnapshot: () => ({
        byId: { [sessionId]: { id: sessionId, cwd: '/workspace/demo' } },
        order: [sessionId],
      }) as unknown as ReturnType<Parameters<typeof ScenarioSlotBar>[0]['sessionList']['getSnapshot']>,
    }

    const slotBarProps = {
      addressedSessionId: sessionId, transport, store, sessionList, pluginSignal: controller.signal, t,
      session: { id: sessionId, subagent: null },
      input: { phase: 'plain', draft: '' },
      inputActions: { captureInsertion: () => ({ start: 0, end: 0, draftRev: 1 }), insertText, submit },
    } as unknown as ScenarioSlotBarProps

    render(createElement(ScenarioSlotBar, slotBarProps))

    await waitFor(() => { expect(screen.getByText(/Connected · 2 repositories/)).toBeDefined() })
    fireEvent.change(screen.getByLabelText(new RegExp(en.scenarioRepoId)), { target: { value: 'project_b' } })
    fireEvent.click(screen.getByRole('button', { name: en.scenarioSend }))

    await waitFor(() => {
      expect(call).toHaveBeenCalledWith('/api', 'modeling.templates.compileAndPreparePrompt', {
        sessionId,
        draft: {
          templateId: 'wf-3', workspaceRoot: '/workspace/demo',
          slots: { repoUrl: 'http://localhost:7200', repoId: 'project_b' },
        },
      }, expect.any(AbortSignal))
    })
    expect(submit).toHaveBeenCalledTimes(1)
    await scope.dispose()
    await store.dispose()
  })
})
