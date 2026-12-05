/** Verifies slash selection and generation cleanup through the native consume event shape. */
import { Context } from '@deepseek-ai/cordis'
import type { InputTriggerPick } from '@deepseek-ai/dsh-client-ui-input-trigger/client'
import { promptTemplateSpecSchema } from '@modeling/dsh-modeling-protocol'
import { describe, expect, it, vi } from 'vitest'

import { SessionUiStore } from '../src/client/store/session-ui.ts'
import { createScenarioTriggerSource } from '../src/client/templates/trigger-source.ts'

type SessionId = InputTriggerPick['session']['sessionId']
const first = 'session-first' as SessionId
const second = 'session-second' as SessionId
const fixtures = [
  ['model-feature', '单功能完整建模', 'scenario3'],
  ['model-dsl-align', 'DSL 对齐与语法复验', 'align'],
  ['model-dsl-to-ttl', '本地 TTL 转换与校验', 'scenario7'],
  ['model-graphdb-upload', '授权上传至 GraphDB', 'scenario8'],
].map(([slashName, label, alias]) => promptTemplateSpecSchema.parse({
  recordSchemaVersion: 1, templateId: slashName, slashName, label, aliases: [alias],
  autoContextBindings: [], userSlots: [], immutableGuardrails: [], expectedArtifacts: [],
  promptBodyTemplate: 'fixture', source: 'builtin', targetKind: 'skill', targetId: 'fixture',
}))

describe('Phase 3 scenario slash source', () => {
  it('matches Chinese and English subsequences and leaves native bare-line arbitration to Harness', async () => {
    const list = vi.fn(() => Promise.resolve(fixtures))
    const source = createScenarioTriggerSource({ list, label: spec => spec.label, section: () => '建模场景模板', select: () => true })
    const session = { sessionId: first }
    const req = { position: 'leading', drilled: false, signal: new AbortController().signal } as const
    for (const [query, expected] of [
      ['单功能', 'model-feature'], ['AlIgN', 'model-dsl-align'], ['ttl', 'model-dsl-to-ttl'], ['scenario8', 'model-graphdb-upload'],
    ]) {
      const candidates = await source.candidates(session, { ...req, query: query ?? '' })
      expect(candidates.map(candidate => candidate.name)).toEqual([expected])
      expect(candidates[0]?.section).toBe('建模场景模板')
    }
    expect(await source.candidates(session, { ...req, query: 'plan' })).toEqual([])
    expect('matchEnter' in source).toBe(false)
    expect('matchSpace' in source).toBe(false)
    expect(list).toHaveBeenCalledTimes(1)
  })

  it('activates the picked Session only after its exact token was accepted, then disposes the draft with the scope', async () => {
    const ctx = new Context()
    const scope = ctx.plugin(() => {})
    const other = ctx.plugin(() => {})
    const store = new SessionUiStore(id => id === first ? scope.ctx : other.ctx)
    const consume = vi.fn(() => false)
    const source = createScenarioTriggerSource({
      list: () => Promise.resolve(fixtures), label: spec => spec.label, section: () => '建模场景模板',
      select(pick, template) {
        if (!consume()) return false
        store.openTemplateDraft(pick.session.sessionId, template)
        return true
      },
    })
    const session = { sessionId: first }
    const [candidate] = await source.candidates(session, {
      position: 'leading', query: '单功能', drilled: false, signal: new AbortController().signal,
    })
    if (candidate === undefined) throw new Error('Fixture candidate was not found')
    const pick: InputTriggerPick = { candidate, session, position: 'leading', via: 'menu', action: 'pick', span: { start: 0, end: 4, draftRev: 7 } }
    expect(source.onPick(pick)).toBeUndefined()
    expect(store.get(first)).toBeUndefined()
    consume.mockReturnValue(true)
    expect(source.onPick(pick)).toBe('handled')
    expect(store.get(first)?.template.templateId).toBe('model-feature')
    expect(store.get(second)).toBeUndefined()
    await scope.dispose()
    expect(store.get(first)).toBeUndefined()
    await store.dispose()
    await other.dispose()
  })
})
