// @vitest-environment jsdom
/** Exercises the real upload gate, request owner and graph cleanup against in-memory rendering adapters. */
import { projectIdSchema } from '@modeling/dsh-modeling-protocol'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GraphdbRelationshipPanel } from '../src/client/graph-g6/index.ts'
import type { GraphdbRelationshipPanelProps } from '../src/client/graph-g6/index.ts'
import { en } from '../src/client/locales.ts'
import { page, record, synced } from './graph-fixture.ts'

const harness = vi.hoisted(() => ({
  listeners: new Map<string, (event: { target: { id: string } }) => void>(),
  destroy: vi.fn(), disconnect: vi.fn(), terminate: vi.fn(), post: vi.fn(), revoke: vi.fn(),
}))
vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({ Button: 'button' }))
vi.mock('@antv/g-canvas', () => ({ Renderer: vi.fn() }))
vi.mock('@antv/g6', () => ({
  Graph: class {
    on(name: string, listener: (event: { target: { id: string } }) => void) { harness.listeners.set(name, listener) }
    destroy() {
      harness.destroy()
      harness.listeners.clear()
    }
  },
  NodeEvent: { CLICK: 'click', DBLCLICK: 'dblclick' }, EdgeEvent: { CLICK: 'edge' }, CanvasEvent: { CLICK: 'clear' },
  GraphEvent: { AFTER_DRAW: 'draw', AFTER_TRANSFORM: 'transform' },
}))

function emit(event: string, id: string) {
  act(() => { harness.listeners.get(event)?.({ target: { id } }) })
}

function fixture() {
  const call = vi.fn<GraphdbRelationshipPanelProps['transport']['call']>().mockResolvedValue({ ok: true, value: page() })
  const messages = new Map(Object.entries(en))
  const props = {
    projectId: projectIdSchema.parse('project-1'), sessionId: 'session-1', transport: { call },
    signal: new AbortController().signal, syncStatus: synced, graphdbConfig: { repoUrl: record.repoUrl, repoId: record.repoId },
    t: key => messages.get(key) ?? key, openResource: vi.fn(), onPrepareUpload: vi.fn(), onOpenSettings: vi.fn(),
    onJumpToRequirement: vi.fn(), onQuoteElement: vi.fn(), onTriggerAction: vi.fn(),
  } satisfies GraphdbRelationshipPanelProps
  return { props, call }
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    disconnect = harness.disconnect
  })
  vi.stubGlobal('__MODELING_GRAPH_WORKER__', 'worker')
  vi.stubGlobal('Worker', class {
    postMessage = harness.post
    terminate = harness.terminate
  })
  vi.stubGlobal('URL', class extends URL {
    static override createObjectURL() { return 'blob:worker' }
    static override revokeObjectURL = harness.revoke
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('INV-10 GraphDB workbench panel', () => {
  it('makes zero queries before upload and automatically loads the confirmed Unicode repository', async () => {
    const { props, call } = fixture()
    const panel = render(createElement(GraphdbRelationshipPanel, { ...props, syncStatus: { status: 'never-synced' } }))
    expect(screen.getByText(en.graphUploadTitle)).toBeTruthy()
    fireEvent.click(screen.getByText(en.graphUpload))
    fireEvent.click(screen.getByText(en.graphSettings))
    expect(props.onPrepareUpload).toHaveBeenCalledOnce()
    expect(props.onOpenSettings).toHaveBeenCalledOnce()
    expect(call).not.toHaveBeenCalled()
    panel.rerender(createElement(GraphdbRelationshipPanel, props))
    await waitFor(() => { expect(harness.post).toHaveBeenCalledOnce() })
    expect(call).toHaveBeenCalledWith('modeling.graph.queryGraphdb', expect.objectContaining({
      projectId: props.projectId, depth: 1, nodeTypes: ['Requirement'],
    }), expect.any(AbortSignal))
    expect(screen.getByRole('banner').textContent).toContain(record.repoId)
    expect(screen.getByRole('contentinfo').textContent).toContain(record.repoUrl + ' / ' + record.repoId)
    emit('click', 'a')
    expect(screen.getByText('a-value')).toBeTruthy()
    fireEvent.click(screen.getByText(en.graphSource))
    expect(props.openResource).toHaveBeenCalledWith('dsh-resource://file/session/session-1/source/a.md')
    fireEvent.click(screen.getByText(en.graphJump))
    expect(props.onJumpToRequirement).toHaveBeenCalledWith(expect.objectContaining({ id: 'a' }))
    emit('edge', 'a-bexplicit')
    expect(screen.getByText('urn:ref')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'b' }))
    expect(screen.getByText('b-value')).toBeTruthy()
    fireEvent.change(screen.getByLabelText(en.graphDepth), { target: { value: '3' } })
    fireEvent.change(screen.getByLabelText(en.graphOrigin), { target: { value: 'inferred' } })
    call.mockResolvedValueOnce({ ok: true, value: page(['b', 'c'], ['inferred']) })
    emit('dblclick', 'b')
    await screen.findByText(/Nodes 0\/3/)
    expect(call.mock.calls.at(-1)?.[1]).toMatchObject({ root: 'b', depth: 3, origin: 'inferred' })
    expect(screen.getByRole('contentinfo').textContent).toContain('Edges 0/2')
    panel.unmount()
    expect(harness.destroy).toHaveBeenCalledOnce()
    expect(harness.listeners.size).toBe(0)
    expect(harness.disconnect).toHaveBeenCalledOnce()
    expect(harness.terminate.mock.calls.length).toBe(harness.post.mock.calls.length)
    expect(harness.revoke).toHaveBeenCalledWith('blob:worker')
  })

  it('aborts obsolete lookups on project change and ignores their late results', async () => {
    const { props, call } = fixture()
    let release = () => {}
    call.mockImplementationOnce(() => new Promise((resolve) => {
      release = () => { resolve({ ok: true, value: page() }) }
    })).mockImplementationOnce(() => new Promise(() => {}))
    const panel = render(createElement(GraphdbRelationshipPanel, { ...props, initialRoot: 'Name a' }))
    expect(call.mock.calls[0]?.[1].root).toBe('Name a')
    panel.rerender(createElement(GraphdbRelationshipPanel, { ...props, projectId: projectIdSchema.parse('project-2') }))
    expect(call.mock.calls[0]?.[2].aborted).toBe(true)
    await act(async () => { release() })
    expect(screen.queryByRole('contentinfo')).toBeNull()
    panel.unmount()
    expect(call.mock.calls[1]?.[2].aborted).toBe(true)
  })

  it('rejects a mismatched upload result and can retry an exact root', async () => {
    const { props, call } = fixture()
    const graph = page()
    call.mockResolvedValueOnce({ ok: true, value: { ...graph, meta: {
      ...graph.meta, syncStatus: { ...synced, syncRecord: { ...record, repoId: 'another' } },
    } } })
    render(createElement(GraphdbRelationshipPanel, { ...props, initialRoot: 'a' }))
    fireEvent.click(await screen.findByText(en.dslRetry))
    expect(await screen.findByText('a-value')).toBeTruthy()
    expect(call.mock.calls[1]?.[1].root).toBe('a')
  })
})

describe('REG-07 GraphDB drift', () => {
  it('shows both independent causes and never queries an unconfirmed destination', async () => {
    const { props, call } = fixture()
    const show = (local: boolean, target: boolean) => createElement(GraphdbRelationshipPanel, {
      ...props, graphdbConfig: target ? { repoUrl: 'https://graph.invalid', repoId: '其他库' } : props.graphdbConfig,
      syncStatus: { status: 'stale', syncRecord: record, driftReasons: [
        ...local ? ['local-model' as const] : [], ...target ? ['destination' as const] : [],
      ] },
    })
    const panel = render(show(true, false))
    expect(screen.getByRole('alert').textContent).toContain(en.graphLocalDrift)
    expect(screen.getByRole('alert').textContent).toContain(record.snapshotId)
    panel.rerender(show(false, true))
    expect(screen.getByRole('alert').textContent).toContain('其他库')
    expect(screen.getByRole('alert').textContent).not.toContain(en.graphLocalDrift)
    panel.rerender(show(true, true))
    expect(screen.getByRole('alert').textContent).toContain(en.graphLocalDrift)
    expect(screen.getByRole('alert').textContent).toContain(en.graphTargetDrift)
    expect((await screen.findByRole('contentinfo')).textContent).toContain(record.repoId)
    expect(call).toHaveBeenCalledOnce()
    expect(call.mock.calls[0]?.[1]).not.toHaveProperty('repoId')
    expect(call.mock.calls[0]?.[1]).not.toHaveProperty('repoUrl')
  })
})
