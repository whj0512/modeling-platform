// @vitest-environment jsdom
/** Exercises linked artifact activation, graph provenance and filtering without network access. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createElement, useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { workspaceWorkbenchSnapshotSchema } from '@modeling/dsh-modeling-protocol'
import { ModelingClientTransport } from '@modeling/dsh-modeling-ui/client/transport'
import { WorkspaceRequirementsPane } from '../src/client/workbench/WorkspaceRequirementsPane.tsx'
import { locateRequirement, relationshipDraft } from '../src/client/workbench/workbench-store.ts'
import type { WorkbenchSelection } from '../src/client/workbench/workbench-store.ts'
import type { DslDualViewEditorProps } from '../src/client/dsl/DslDualViewEditor.tsx'
import { en } from '../src/client/locales.ts'
import { page, record } from './graph-fixture.ts'

vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({ Button: 'button' }))
vi.mock('../src/client/dsl/DslDualViewEditor.tsx', () => ({
  DslDualViewEditor: ({ highlightAnchor, highlightRequirementId, file }: DslDualViewEditorProps) =>
    createElement('pre', null, [file.filePath, highlightAnchor, highlightRequirementId].join(' ')),
}))
afterEach(() => {
  cleanup()
  Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView')
})

const file = { relPath: 'door/Environment.dsl', dimension: 'IBD', exists: true }
const data = workspaceWorkbenchSnapshotSchema.parse({
  projectId: 'project-test', graphdbSyncStatus: { status: 'never-synced' }, warnings: [],
  summary: { featureCount: 1, requirementCount: 2, testableCount: 2, coveredCount: 2, partialCount: 0, missingCount: 0, dslFileCount: 1 },
  features: [{
    featureDir: 'door', name: 'Door', dslFiles: [file],
    requirements: ['R1', 'R2'].map(id => ({
      requirement_id: id, source_location: { start_line: 3, end_line: 4, section: '1.2' }, source_text: 'Source ' + id,
      requirement_type: 'functional', responsibility_scope: 'current', preconditions: [], trigger: '', expected_results: [],
      evidence: [], inferred: false, reason: '', testability: 'testable',
      coverage: { status: 'covered', assertions: [], uncovered_assertions: [], reason: '', artifacts: [{ ...file, anchor: id + '-anchor' }] },
    })),
  }],
})

it('INV-10 toggles features, shows requirement details first, switches to DSL editor and exposes feature DSL catalog', async () => {
  const call = vi.fn(() => Promise.resolve({ ok: true as const, value: { text: 'Environment {}', sha256: 'a'.repeat(64), readOnly: false } }))
  const transport = new ModelingClientTransport({ rpc: { call } })
  const graph = vi.fn()
  const signal = new AbortController().signal
  const node = page(['R2', 'other']).nodes[0]
  if (!node) throw new Error('Expected a node')
  const target = locateRequirement(data.features, node)
  expect(target).toEqual({ dir: 'door', id: 'R2' })
  const copy: Readonly<Record<string, string>> = en
  const scroll = vi.fn()
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: scroll })
  function Fixture() {
    const [selection, select] = useState<WorkbenchSelection | undefined>(target)
    return createElement(WorkspaceRequirementsPane, {
      data, transport, signal, sessionId: 'session-test', t: key => copy[key] ?? key, graph, open: vi.fn(),
      selection, select, bridge: undefined,
    })
  }
  render(createElement(Fixture))
  expect(screen.getByText('Source R2')).toBeTruthy()
  expect(screen.queryByText('door/Environment.dsl R2-anchor R2')).toBeNull()
  expect(screen.queryByText(en.wbFeatureOverview)).toBeNull()
  expect(call).not.toHaveBeenCalled()
  expect(scroll).toHaveBeenCalled()

  fireEvent.click(screen.getByRole('button', { name: `${en.wbCollapseFeature} Door` }))
  expect(screen.queryByRole('button', { name: /R1/ })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: `${en.wbExpandFeature} Door` }))
  expect(screen.getByRole('button', { name: /R1/ })).toBeTruthy()

  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Source R1' } })
  expect(screen.queryByText('Source R2')).toBeNull()
  expect(screen.getByText('Source R1')).toBeTruthy()

  fireEvent.click(screen.getByText('Environment.dsl#R1-anchor'))
  await screen.findByText('door/Environment.dsl R1-anchor R1')
  expect(call).toHaveBeenCalledWith('/api', 'modeling.dsl.readFile', {
    projectId: 'project-test', relPath: file.relPath,
  }, expect.any(AbortSignal))

  fireEvent.click(screen.getByText(en.wbBackDetail))
  expect(screen.getByText('Source R1')).toBeTruthy()
  fireEvent.click(screen.getByText(en.wbLocate))
  expect(graph).toHaveBeenCalledWith('R1')

  fireEvent.click(screen.getByTitle('door'))
  expect(screen.getByText(en.wbFeatureOverview)).toBeTruthy()
  fireEvent.click(screen.getByText('door/Environment.dsl'))
  await screen.findByText('door/Environment.dsl', { selector: 'pre' })
  expect(screen.getByText(en.wbBackFeature)).toBeTruthy()
})

it('uses a matched Markdown source for relation checks and keeps read-only fallback on the uploaded repository', () => {
  const source = page(['R2', 'target']).nodes[0]
  const sync = { status: 'stale' as const, syncRecord: record }
  const features = data.features.map(feature => ({ ...feature, source: { path: 'source/R2.md' } }))
  expect(relationshipDraft(features, sync, source)).toEqual({
    template: 'model-check-relations', slots: { featureMdPath: 'source/R2.md' },
  })
  expect(relationshipDraft(data.features, sync, source)).toEqual({
    template: 'model-relations-query',
    slots: { featureName: 'Door', repoUrl: record.repoUrl, repoId: record.repoId },
  })
})
