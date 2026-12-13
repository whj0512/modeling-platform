// @vitest-environment jsdom
/** Exercises configuration writes and read-only audit paging through the actual transport schemas. */
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { en } from '../src/client/locales.ts'
import { ProjectSettings } from '../src/client/settings/ProjectSettings.tsx'
import { ModelingClientTransport } from '../src/client/transport/client.ts'

vi.mock('../src/client/graphdb/GraphdbDestinationPicker.tsx', () => ({
  GraphdbDestinationPicker: ({ onRepoIdChange }: { onRepoIdChange: (id: string) => void }) =>
    createElement('button', { onClick: () => { onRepoIdChange('new-repo') } }, 'Pick'),
  isValidGraphdbUrl: () => true, isValidGraphdbRepoId: () => true, normalizeGraphdbUrlText: (s: string) => s,
}))
afterEach(cleanup)

describe('Modeling settings', () => {
  it('persists destination, concurrency and pack, and requests the second audit page', async () => {
    const projectId = 'project-1'
    const project = { projectId, recordSchemaVersion: 1, workspaceRoot: '/demo', activeBaselineId: null, baselines: [], readonlyBaselinePaths: [] }
    const pack = { id: 'rail', name: 'Rail', grammarValidator: 'check', tboxPaths: [], shaclPaths: [], relationTaxonomy: {}, defaultGuardrails: [] }
    const graphdbConfig = { repoUrl: 'http://localhost:7200', repoId: 'demo' }
    const rows = Array.from({ length: 11 }, (_, index) => ({
      recordSchemaVersion: 1, projectId, auditId: 'id-' + String(index), timestamp: '2026-12-13T00:00:00Z', sessionId: 'session',
      category: 'gate', actor: 'user-' + String(index), targetResource: 'file', scopeSummary: '', decision: 'passed', details: {},
    }))
    const call = vi.fn((_namespace: string, name: string, request: unknown) => {
      const offset = typeof request === 'object' && request && 'offset' in request && request.offset === 10 ? 10 : 0
      const value = name.endsWith('.getSettings') ? { graphdbConfig, maxConcurrency: 3 }
        : name.endsWith('.listAuditRecords') ? rows.slice(offset)
          : name.includes('domainPacks') ? { packs: [pack], selected: null } : project
      return Promise.resolve({ ok: true as const, value })
    })
    render(createElement(ProjectSettings, {
      t: key => en[key], workspaceRoot: '/demo', transport: new ModelingClientTransport({ rpc: { call } }),
    }))
    await screen.findByText('user-0')
    expect(screen.queryByText('user-10')).toBeNull()
    fireEvent.click(screen.getByText(en.settingsNext))
    await screen.findByText('user-10')
    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '2' } })
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'rail' } })
    fireEvent.click(screen.getByText('Pick'))
    fireEvent.click(screen.getByText(en.settingsSave))
    await screen.findByText(en.settingsSaved)
    expect(call.mock.calls.map(([, name, request]) => [name, request])).toEqual(expect.arrayContaining([
      ['modeling.projects.updateGraphdbConfig', { projectId, graphdbConfig: { ...graphdbConfig, repoId: 'new-repo' } }],
      ['modeling.projects.updateConcurrency', { projectId, maxConcurrency: 2 }],
      ['modeling.domainPacks.select', { projectId, packId: 'rail' }],
    ]))
    call.mockClear()
    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '4' } })
    fireEvent.click(screen.getByText(en.settingsSave))
    await screen.findByText(en.settingsSaved)
    expect(call.mock.calls.map(([, name]) => name)).toEqual(['modeling.projects.updateConcurrency'])
  })
})
