/** Checks that native validation accepts the platform storage names and that handles are released on unload. */
import { Context } from '@deepseek-ai/cordis'
import type { DomainSpec } from '@deepseek-ai/dsh-storage-domain'
import { describe, expect, it, vi } from 'vitest'

import { openModelingDomains } from '../src/storage/domains.ts'

const expected = [
  { name: 'modeling_skills', tables: ['folders', 'skill_meta'] },
  { name: 'modeling_workflows', tables: ['workflows', 'versions'] },
  { name: 'modeling_workflow_runs', tables: ['runs'] },
  { name: 'modeling_templates', tables: ['templates'] },
  { name: 'modeling_projects', tables: ['projects'] },
  { name: 'modeling_audit', tables: ['records'] },
]

function storageHarness() {
  const ctx = new Context()
  const handles = new Set<string>()
  let notifyAllOpen: () => void = () => {}
  const open = vi.fn(async (spec: DomainSpec) => {
    if (handles.has(spec.name)) throw new Error('Domain already open')
    handles.add(spec.name)
    if (handles.size === expected.length) notifyAllOpen()
    return { close: async () => { handles.delete(spec.name) } }
  })
  ctx.reflect.provide('storageDomain', { open })
  const waitForAll = () => new Promise<void>((resolve) => { notifyAllOpen = resolve })
  return { ctx, open, handles, waitForAll }
}

describe('Phase 0 Host storage lifecycle', () => {
  it('opens every domain with the exact table names accepted by the native validator', async () => {
    const { ctx, open, waitForAll } = storageHarness()
    const allOpen = waitForAll()
    const plugin = ctx.plugin(openModelingDomains)
    try {
      await plugin.await()
      await allOpen
      expect(open.mock.calls.map(([spec]) => ({
        name: spec.name,
        tables: Object.keys(spec.tables),
        version: spec.version,
      }))).toEqual(expected.map(spec => ({ ...spec, version: 1 })))
    } finally {
      await plugin.dispose()
    }
  })

  it('closes all handles on unload and reopens the same domains on reactivation', async () => {
    const { ctx, handles, waitForAll } = storageHarness()
    for (let round = 0; round < 2; round++) {
      const allOpen = waitForAll()
      const plugin = ctx.plugin(openModelingDomains)
      try {
        await plugin.await()
        await allOpen
        expect([...handles]).toEqual(expected.map(spec => spec.name))
      } finally {
        await plugin.dispose()
      }
      expect(handles.size).toBe(0)
    }
  })
})
