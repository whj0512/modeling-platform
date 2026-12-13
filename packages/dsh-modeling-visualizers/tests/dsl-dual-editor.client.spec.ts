// @vitest-environment jsdom
/** Exercises the real CodeMirror document, save race, portal actions and one-way canvas boundary. */
import type { ConnectionRpcResult } from '@deepseek-ai/dsh-client-connection/client'
import { EditorView } from '@codemirror/view'
import { cleanup, act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MODELING_ERROR_CODES, projectIdSchema } from '@modeling/dsh-modeling-protocol'
import { ModelingClientTransport } from '@modeling/dsh-modeling-ui/client/transport'
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DslDualViewEditor } from '../src/client/dsl/DslDualViewEditor.tsx'
import type { DslDualViewEditorProps } from '../src/client/dsl/DslDualViewEditor.tsx'
import { en } from '../src/client/locales.ts'

const canvas = vi.hoisted(() => ({
  options: vi.fn(), resize: vi.fn(), fit: vi.fn(), addNode: vi.fn(() => ({ id: 'n' })), dispose: vi.fn(),
  on: vi.fn<(name: string, handler: (event: { cell: { id: string } }) => void) => void>(),
}))
vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({ Button: 'button' }))
vi.mock('@antv/x6', () => ({
  Graph: class {
    constructor(options: object) { canvas.options(options) }
    addNode = canvas.addNode
    on = canvas.on
    dispose = canvas.dispose
    getCellCount() { return 1 }
    zoomToFit = canvas.fit
    resize = canvas.resize
  },
}))

const sha256 = 'a'.repeat(64)
const projectId = projectIdSchema.parse('fixture')
const filePath = 'feature/Environment.dsl'
const file = { projectId, filePath, readOnly: false, sha256, dimension: 'IBD' as const, text: 'Environment {\n Machine Demo;\n}' }
const date = '2026-01-01T00:00:00.000Z'
const ok = (value: object) => ({ ok: true as const, value })
const receipt = ok({ relPath: filePath, sha256: 'b'.repeat(64), savedAt: date })
const projection = ok({
  dimension: 'IBD', warnings: [], graphJson: { graph_type: 'IBD', id: 'env', desc: '', connects: [], connectors: [],
    components: [{ id: 'machine', name: 'Demo', type: 'machine', render_config: { x: 0, y: 0, width: 140, height: 120 } }] },
})

function setup(overrides: Partial<DslDualViewEditorProps> = {}, initial?: ConnectionRpcResult<unknown>) {
  const call = vi.fn<() => Promise<ConnectionRpcResult<unknown>>>()
  if (initial) call.mockResolvedValueOnce(initial)
  const options: DslDualViewEditorProps = {
    transport: new ModelingClientTransport({ rpc: { call } }), sessionId: 'session', file, signal: new AbortController().signal,
    onQuote: vi.fn(() => true), openResource: vi.fn(),
    t: key => Object.entries(en).find(([name]) => name === key)?.[1] ?? key, ...overrides,
  }
  const component = render(createElement(DslDualViewEditor, options))
  const content = component.container.querySelector('.modeling-dsl-code')?.shadowRoot?.querySelector<HTMLElement>('.cm-content')
  if (!content) throw new Error('Missing editor')
  const view = EditorView.findFromDOM(content)
  if (!view) throw new Error('Missing view')
  const edit = (insert: string) => { act(() => { view.dispatch({ changes: { from: view.state.doc.length, insert } }) }) }
  const save = () => fireEvent.keyDown(content, { key: 's', code: 'KeyS', ctrlKey: true })
  return { ...component, options, view, edit, save, call }
}

beforeEach(() => {
  // jsdom lacks the Range geometry that CodeMirror measures on animation frames.
  Object.defineProperties(Range.prototype, {
    getClientRects: { configurable: true, value: () => [] },
    getBoundingClientRect: { configurable: true, value: () => new DOMRect() },
  })
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    disconnect() {}
    unobserve() {}
  })
  vi.clearAllMocks()
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  Reflect.deleteProperty(Range.prototype, 'getClientRects')
  Reflect.deleteProperty(Range.prototype, 'getBoundingClientRect')
  localStorage.clear()
})

describe('INV-10 DSL editor', () => {
  it('restores a session draft, quotes an anchor and commits the exact buffer using Ctrl+S', async () => {
    const first = setup({ highlightAnchor: '#Demo' })
    fireEvent.click(screen.getByText(en.dslQuote))
    expect(first.options.onQuote).toHaveBeenCalledWith(expect.objectContaining({ summary: ' Machine Demo;' }))
    first.edit('\n// note')
    expect(localStorage.length).toBe(1)
    first.unmount()
    const second = setup()
    expect(second.view.state.doc.toString()).toBe(file.text + '\n// note')
    second.call.mockResolvedValueOnce(receipt)
    second.save()
    await waitFor(() => { expect(localStorage.length).toBe(0) })
    expect(second.call).toHaveBeenCalledWith('/api', 'modeling.dsl.saveFile', {
      projectId, relPath: filePath, expectedSha256: sha256, dslText: file.text + '\n// note',
    }, expect.any(AbortSignal))
  })

  it('retains newer edits while a save is pending and uses the new precondition', async () => {
    const { edit, save, call } = setup()
    let release: (value: typeof receipt) => void = () => { throw new Error('Missing resolver') }
    const deferred = new Promise<typeof receipt>((resolve) => { release = resolve })
    call.mockReturnValueOnce(deferred)
    edit(' ')
    save()
    edit(' more')
    await act(async () => { release(receipt); await deferred })
    expect(localStorage.length).toBe(1)
    call.mockResolvedValueOnce(receipt)
    save()
    await waitFor(() => { expect(localStorage.length).toBe(0) })
    expect(call).toHaveBeenLastCalledWith('/api', 'modeling.dsl.saveFile',
      expect.objectContaining({ expectedSha256: 'b'.repeat(64), dslText: file.text + '  more' }), expect.any(AbortSignal))
  })

  it('opens history for protected files but cannot save them', async () => {
    const { options, view, save, call } = setup({ file: { ...file, readOnly: true } })
    expect(view.state.readOnly).toBe(true)
    expect(screen.queryByText(en.dslSave)).toBeNull()
    save()
    expect(call).not.toHaveBeenCalled()
    call.mockResolvedValueOnce(ok([{
      recordSchemaVersion: 1, snapshotId: 'snap-old', projectId, baselineId: null, createdAt: date, trigger: 'pre-align',
      scope: { kind: 'project' }, files: { [filePath]: { sha256, size: 10 } },
    }]))
    fireEvent.click(screen.getByText(en.dslDiff))
    await waitFor(() => { expect(options.openResource).toHaveBeenCalledWith(
      'dsh-resource://modeling/diff/fixture?left=snap-old&right=feature%2FEnvironment.dsl&mode=text&relpath=feature%2FEnvironment.dsl',
    ) })
  })

  it('tracks the available frame when X6 pins its own mount to the initial size', async () => {
    const observers = new Map<Element, () => void>()
    vi.stubGlobal('ResizeObserver', class {
      constructor(private readonly callback: () => void) {}
      observe(element: Element) { observers.set(element, this.callback) }
      unobserve(element: Element) { observers.delete(element) }
      disconnect() {
        for (const [element, callback] of observers) {
          if (callback === this.callback) observers.delete(element)
        }
      }
    })
    const { container, call, unmount } = setup()
    call.mockResolvedValueOnce(projection)
    fireEvent.click(screen.getByText(en.dslVisual))
    await waitFor(() => { expect(canvas.addNode).toHaveBeenCalledOnce() })
    const frame = container.querySelector('.modeling-dsl-flow')
    const mount = container.querySelector('.modeling-dsl-canvas')
    if (!frame || !mount) throw new Error('Missing canvas')
    Object.defineProperties(mount, { clientWidth: { value: 320 }, clientHeight: { value: 400 } })
    for (const [width, height] of [[320, 400], [816, 400], [0, 0], [360, 280]]) {
      Object.defineProperties(frame, {
        clientWidth: { configurable: true, value: width },
        clientHeight: { configurable: true, value: height },
      })
      observers.get(frame)?.()
    }
    expect(canvas.resize.mock.calls).toEqual([[320, 400], [816, 400], [360, 280]])
    expect(canvas.fit).toHaveBeenCalledTimes(3)
    expect(canvas.options).toHaveBeenCalledOnce()
    unmount()
    expect(observers.has(frame)).toBe(false)
  })

  it('projects unsaved text, selects an element and disposes without writing back', async () => {
    const { edit, call, options } = setup()
    edit(' ')
    call.mockResolvedValueOnce(projection)
    fireEvent.click(screen.getByText(en.dslVisual))
    await waitFor(() => { expect(canvas.addNode).toHaveBeenCalledOnce() })
    expect(call).toHaveBeenCalledWith('/api', 'modeling.dsl.toGraph',
      { projectId, filePath, dimension: 'IBD', dslText: file.text + ' ' }, expect.any(AbortSignal))
    expect(canvas.options).toHaveBeenCalledWith(expect.objectContaining({ interacting: false, panning: true }))
    expect(canvas.on.mock.calls.map(([name]) => name)).toEqual(['cell:click', 'blank:click'])
    act(() => { canvas.on.mock.calls[0]?.[1]({ cell: { id: 'n' } }) })
    expect(screen.getByText('machine · Demo')).toBeTruthy()
    fireEvent.click(screen.getByRole('complementary').querySelector(':scope > button') ?? screen.getByRole('complementary'))
    expect(options.onQuote).toHaveBeenCalledWith(expect.objectContaining({ elementName: 'Demo', dimension: 'IBD' }))
    fireEvent.click(screen.getByText(en.dslText))
    expect(canvas.dispose).toHaveBeenCalledOnce()
    expect(call).toHaveBeenCalledOnce()
  })

  it('allows editing without Environment.dsl and retries after the file becomes available', async () => {
    const { view, call } = setup({ file: { ...file, dimension: 'ESD', filePath: 'ExternalScenarios/send.dsl', text: 'Scenario A {}' } },
      { ok: false, error: { code: MODELING_ERROR_CODES.ENVIRONMENT_DSL_REQUIRED, message: 'missing', details: {} } })
    expect((await screen.findByRole('alert')).textContent).toContain(en.dslMissing)
    expect(view.state.readOnly).toBe(false)
    const visual = screen.getByRole('button', { name: en.dslVisual })
    expect(visual.hasAttribute('disabled')).toBe(true)
    call.mockResolvedValueOnce(ok({ dimension: 'ESD', warnings: [], graphJson: {
      id: 'A', name: 'A', graph_type: 'ESD', components: [], interactions: [], interactionRelations: [], children: [],
    } }))
    fireEvent.click(screen.getByText(en.dslRetry))
    await waitFor(() => { expect(visual.hasAttribute('disabled')).toBe(false) })
  })

  it('isolates session drafts and detects changed content after a save conflict', async () => {
    const first = setup({ file: { ...file, text: '// req: R1\nEnvironment {}' }, highlightRequirementId: 'R1' })
    expect(first.view.state.sliceDoc(0, first.view.state.selection.main.to)).toBe('// req: R1')
    first.edit(' draft')
    first.call.mockResolvedValueOnce({ ok: false, error: { code: MODELING_ERROR_CODES.CONFLICT, message: 'conflict', details: {} } })
    first.save()
    expect((await screen.findByRole('alert')).textContent).toBe(en.dslConflict)
    expect(first.call).toHaveBeenCalledOnce()
    first.unmount()
    const other = setup({ sessionId: 'other' })
    expect(other.view.state.doc.toString()).toBe(file.text)
    other.unmount()
    const changed = setup({ file: { ...file, sha256: 'c'.repeat(64) } })
    expect(changed.view.state.doc.toString()).toBe(file.text)
    expect(screen.getByText(en.dslStale, { exact: false })).toBeTruthy()
    expect(localStorage.length).toBe(1)
  })

  it('keeps syntax diagnostics on the editable view', async () => {
    const { call, view } = setup()
    call.mockResolvedValueOnce({ ok: false, error: { code: MODELING_ERROR_CODES.INVALID_INPUT,
      message: 'Missing name', details: { line: 2, column: 3 } } })
    fireEvent.click(screen.getByText(en.dslVisual))
    expect((await screen.findByRole('alert')).textContent).toContain('2:3 Missing name')
    expect(view.dom.querySelector('.cm-lintRange-error')).toBeTruthy()
    expect(canvas.options).not.toHaveBeenCalled()
  })
})
