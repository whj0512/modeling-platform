/** Ensures quotes and slash prefills target the originating Session only. */
import { Context } from '@deepseek-ai/cordis'
import { expect, it, vi } from 'vitest'
import type { SessionStandardProps } from '@deepseek-ai/dsh-client-ui-slots'
import { SelectionQuoteBridge, selectionText } from '../src/client/extensions/SelectionQuoteBridge.ts'
import { page } from './graph-fixture.ts'

it('returns the exact source, text, element or edge to the selected conversation', () => {
  const ctx = new Context()
  const openSession = vi.fn()
  const stage = vi.fn()
  const prefillTemplateSlot = vi.fn()
  ctx.reflect.provide('uiWorkspace', { openSession })
  ctx.reflect.provide('modelingSessionUi', { store: { stage, prefillTemplateSlot } })
  const sessionId = 'session-a' as SessionStandardProps['sessionId']
  const bridge = new SelectionQuoteBridge(ctx, sessionId)
  const edge = page().edges[0]
  if (!edge) throw new Error('Expected a relationship')
  const quote = selectionText(edge)
  expect(quote).toContain('a → ref → b')
  for (const text of ['REQ-1', quote, ...['dsl', 'machine'].map(elementType => selectionText({
    filePath: 'Environment.dsl', dimension: 'IBD', elementName: 'Door', elementType, summary: 'Locked',
  }))]) {
    expect(bridge.quote(text)).toBe(true)
    expect(stage).toHaveBeenLastCalledWith(sessionId, { quote: text })
  }
  bridge.prefill('model-dsl-align', { focusIssues: quote })
  expect(prefillTemplateSlot).toHaveBeenCalledWith(sessionId, 'model-dsl-align', { focusIssues: quote })
  expect(stage).toHaveBeenLastCalledWith(sessionId, { template: 'model-dsl-align' })
  expect(openSession).toHaveBeenCalledTimes(5)
  expect(openSession).toHaveBeenLastCalledWith(sessionId)
})
