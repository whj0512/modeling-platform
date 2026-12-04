/** Verifies native discovery, catalog changes, safe preview and referenced archive semantics. */
import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { MODELING_ERROR_CODES, skillNameSchema, workflowRecordSchema } from '@modeling/dsh-modeling-protocol'
import type { SkillTreeSnapshot } from '@modeling/dsh-modeling-protocol'
import { describe, expect, it, vi } from 'vitest'

import { builtinSkillContracts } from '../src/skills/builtin-contracts.ts'
import { bindNativeSkillSync } from '../src/transport/skill-routes.ts'
import { instructions, skillFixture } from './skill-fixture.ts'

describe('Phase 2 native Skill catalog', () => {
  it('files all sixteen presets and other native Skills on cold startup and exposes package children read-only', async () => {
    const { catalog, add, signal } = await skillFixture()
    await Promise.all([...builtinSkillContracts.keys(), 'user-fixture'].map(add))
    await catalog.reconcileWithNativeCatalog(signal)
    const snapshot = catalog.getTreeSnapshot()
    expect(snapshot.folders).toHaveLength(8)
    expect(snapshot.skillMeta).toHaveLength(17)
    for (const item of snapshot.skillMeta) {
      expect(item.folderId).toBe(builtinSkillContracts.get(item.skillName)?.folderId ?? 'unfiled')
      expect(item.physicalStatus).toBe('present')
    }
    const name = skillNameSchema.parse('requirement-externalscenario')
    const details = await catalog.getDetail(name, signal)
    expect(details.files).toEqual([
      { kind: 'directory', path: 'scripts' }, { kind: 'file', path: 'scripts/check.py' }, { kind: 'file', path: 'SKILL.md' },
    ])
    await expect(catalog.readPackageFile(name, 'scripts/check.py', signal)).resolves.toBe('print(1)\n')
    await expect(catalog.readPackageFile(name, '../other/SKILL.md', signal)).rejects.toMatchObject({ code: MODELING_ERROR_CODES.INVALID_INPUT })
    expect(catalog.getRelationGraph(signal).edges).toEqual(expect.arrayContaining([
      { kind: 'contract-flow', from: 'requirement-chunk-segment', to: 'requirement-chunk-extract', artifacts: ['chunks.json'] },
      { kind: 'folder-sibling', from: 'requirement-environment', to: 'requirement-externalscenario' },
    ]))
  })

  it('debounces native events, delivers snapshots and releases the listener and timers on unload', async () => {
    const { catalog, add, root, list } = await skillFixture()
    const ctx = new Context()
    const plugin = ctx.plugin(async (local) => { await bindNativeSkillSync(local, catalog) })
    await plugin.await()
    const control = new AbortController()
    const frames: SkillTreeSnapshot[] = []
    const subscription = catalog.subscribe((snapshot) => { frames.push(snapshot) }, control.signal)
    vi.useFakeTimers()
    try {
      await add('outside-change')
      const added = new Promise<void>((resolve) => { list.mockImplementationOnce(async () => {
        resolve()
        return [{
          name: 'outside-change', source: 'user-dsh', description: 'Fixture', provider: 'fixture',
          path: join(root, 'outside-change', 'SKILL.md'), invocation: { modelInvocable: true, userInvocable: true },
        }]
      }) })
      ctx.emit('skills/change')
      ctx.emit('skills/change')
      await vi.advanceTimersByTimeAsync(199)
      expect(list).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(1)
      await added
      await catalog.reconcileWithNativeCatalog(control.signal)
      expect(list).toHaveBeenCalledTimes(3)
      expect(frames.at(-1)?.skillMeta[0]).toMatchObject({ folderId: 'unfiled', physicalStatus: 'present' })
      await rm(join(root, 'outside-change'), { recursive: true })
      ctx.emit('skills/change')
      await vi.advanceTimersByTimeAsync(200)
      await catalog.reconcileWithNativeCatalog(control.signal)
      expect(frames.at(-1)?.skillMeta[0]).toMatchObject({ skillName: 'outside-change', physicalStatus: 'missing' })
      ctx.emit('skills/change')
      await plugin.dispose()
      ctx.emit('skills/change')
      await vi.advanceTimersByTimeAsync(200)
      expect(vi.getTimerCount()).toBe(0)
      expect(list).toHaveBeenCalledTimes(5)
    } finally {
      control.abort()
      await subscription
      await plugin.dispose()
      vi.useRealTimers()
    }
  })

  it('scans a directory subtree and blocks hard deletion while keeping archived Skills on disk', async () => {
    const name = skillNameSchema.parse('referenced-skill')
    const workflow = workflowRecordSchema.parse({
      recordSchemaVersion: 1, workflowId: 'workflow-1', label: 'Fixture', status: 'draft', updatedAt: new Date(0).toISOString(),
    })
    const { catalog, add, signal } = await skillFixture(names => names.has(name) ? [workflow] : [])
    await add(name)
    await catalog.reconcileWithNativeCatalog(signal)
    const folder = await catalog.createFolder({ parentId: 'unfiled', name: 'Nested' }, signal)
    await catalog.moveSkill({ skillName: name, folderId: folder.folderId }, signal)
    expect(catalog.inspectDeleteImpact({ folderId: 'unfiled' })).toEqual([workflow])
    await expect(catalog.deleteFolder(folder.folderId, signal)).rejects.toMatchObject({ code: MODELING_ERROR_CODES.CONFLICT })
    await expect(catalog.deleteSkill(name, signal)).rejects.toMatchObject({
      code: MODELING_ERROR_CODES.SKILL_IN_USE, details: { workflowIds: ['workflow-1'] },
    })
    await catalog.setStatus(name, 'archived', signal)
    expect(catalog.getTreeSnapshot().skillMeta[0]).toMatchObject({ status: 'archived', physicalStatus: 'present' })
    expect(await catalog.readPackageFile(name, 'SKILL.md', signal)).toContain('Example instructions')
    expect(catalog.getRelationGraph(signal).edges).toContainEqual({ kind: 'workflow-ref', from: name, workflow })
  })

  it('constrains a loose native Markdown Skill to its own instructions', async () => {
    const { catalog, add, list, root, signal } = await skillFixture()
    const name = skillNameSchema.parse('skills')
    const path = join(root, 'SKILL.md')
    await add('neighbor-skill')
    await writeFile(path, instructions(name))
    list.mockResolvedValueOnce([{
      name, path, description: 'Loose file', source: 'user-dsh', provider: 'fixture',
      resourceBase: { kind: 'directory', path: root }, invocation: { modelInvocable: true, userInvocable: true },
    }])
    await catalog.reconcileWithNativeCatalog(signal)
    const detail = await catalog.getDetail(name, signal)
    expect(detail.canDelete).toBe(false)
    expect(detail.files).toEqual([{ path: 'SKILL.md', kind: 'file' }])
    await expect(catalog.readPackageFile(name, 'neighbor-skill/SKILL.md', signal)).rejects.toMatchObject({ code: MODELING_ERROR_CODES.NOT_FOUND })
    await expect(catalog.deleteSkill(name, signal)).rejects.toMatchObject({ code: MODELING_ERROR_CODES.CONFLICT })
  })
})
