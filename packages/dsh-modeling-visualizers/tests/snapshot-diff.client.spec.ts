// @vitest-environment jsdom
/** Checks the mounted tab against live replacements, removals and alignment links. */
import { Context } from '@deepseek-ai/cordis'
import { createElement } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { SnapshotDiffTab } from '../src/client/tabs/SnapshotDiffTab.tsx'
import { en } from '../src/client/locales.ts'

vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({ Button: 'button' }))
afterEach(cleanup)

function fixture() {
  const services = new Context()
  const openResource = vi.fn()
  const prefillTemplateSlot = vi.fn()
  const openSession = vi.fn()
  services.reflect.provide('uiWorkspace', { openSession })
  services.reflect.provide('modelingSessionUi', { store: { stage: vi.fn(), prefillTemplateSlot } })
  const labels = new Map(Object.entries(en))
  const tab = (contentId: string, data: object) => createElement(SnapshotDiffTab, {
    sessionId: 'session-diff', services, t: (key: string) => labels.get(key) ?? key,
    useTabInfo: vi.fn(() => ({ tab: { contentId, actions: { openResource } } })),
    useResource: vi.fn(() => ({ value: { comparison: {}, left: 'old', right: 'new', chunks: [], ...data } })),
  } as Parameters<typeof SnapshotDiffTab>[0])
  return { tab, prefillTemplateSlot, openSession, openResource }
}

it('prefills only checked surviving paths and clears selection on a different comparison', () => {
  const { tab, prefillTemplateSlot, openSession } = fixture()
  const data = { mode: 'chunks', chunks: [
    { kind: 'removed', before: 'gone.md' }, { kind: 'renamed', before: 'old.md', after: 'new.md' },
    { kind: 'added', after: 'extra.md' }, { kind: 'modified', before: 'same.md', after: 'same.md' },
  ] }
  const view = render(tab('first', data))
  expect(screen.getByLabelText(/gone.md/).hasAttribute('disabled')).toBe(true)
  expect(screen.getAllByRole('checkbox')).toHaveLength(4)
  fireEvent.click(screen.getByLabelText(/new.md/))
  fireEvent.click(screen.getByLabelText(/same.md/))
  fireEvent.click(screen.getByText(en.chunkModel))
  expect(openSession).toHaveBeenCalledWith('session-diff')
  expect(prefillTemplateSlot).toHaveBeenCalledWith('session-diff', 'model-feature', { featureMdPaths: ['new.md', 'same.md'] })
  view.rerender(tab('second', data))
  expect(screen.getByText(en.chunkModel).hasAttribute('disabled')).toBe(true)
})

it('pairs edited lines and opens alignment notes in the same session', () => {
  const { tab, openResource } = fixture()
  render(tab('file', { mode: 'text', documents: [{
    relPath: 'a.dsl', unified: '@@ -1 +1 @@\n-before\n+after\n', alignmentChangesPath: 'alignment_changes.md',
  }] }))
  expect(screen.getByText('before').closest('tr')).toBe(screen.getByText('after').closest('tr'))
  fireEvent.click(screen.getByText(en.dslAlign))
  expect(openResource).toHaveBeenCalledWith(expect.stringContaining('alignment_changes.md'))
})

it('distinguishes invisible CRLF changes from edits to the DSL itself', () => {
  const { tab } = fixture()
  render(tab('endings', { mode: 'text', documents: [{
    relPath: 'a.dsl', unified: '@@ -1 +1 @@\n-Environment {}\r\n+Environment {}\n',
  }] }))
  expect(screen.getByText('Environment {} ⟨CRLF⟩').closest('tr')).toBe(screen.getByText('Environment {} ⟨LF⟩').closest('tr'))
})
