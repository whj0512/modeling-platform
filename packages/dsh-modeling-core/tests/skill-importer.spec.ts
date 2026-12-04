/** Exercises defensive ZIP staging and confirmed replacement with no sweep of real user assets. */
import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { MODELING_ERROR_CODES, skillNameSchema } from '@modeling/dsh-modeling-protocol'
import { strToU8 } from 'fflate'

import { instructions, skillFixture, zipBody } from './skill-fixture.ts'

describe('REG-06 native Skill archive import', () => {
  it.each(['../evil.txt', '/evil.txt', '..\\evil.txt', 'pack/../../evil.txt', 'pack/COM1.txt'])(
    'rejects the unsafe entry %s before writing to the native root', async (unsafe) => {
      const { home, root, catalog, signal } = await skillFixture()
      await expect(catalog.prepareImport(zipBody({ 'SKILL.md': instructions('smoke-test'), [unsafe]: 'fixture' }), undefined, signal))
        .rejects.toMatchObject({ code: MODELING_ERROR_CODES.ZIP_SLIP_REJECTED })
      expect(await readdir(root)).toEqual([])
      expect(await readdir(home)).toEqual(['skills'])
    },
  )

  it('rejects symbolic links advertised in ZIP metadata', async () => {
    const { catalog, root, signal } = await skillFixture()
    const body = zipBody({
      'SKILL.md': instructions('link-fixture'),
      'scripts/link': [strToU8('outside.txt'), { os: 3, attrs: 0o120777 << 16 }],
    })
    await expect(catalog.prepareImport(body, undefined, signal)).rejects.toMatchObject({ code: MODELING_ERROR_CODES.ZIP_SLIP_REJECTED })
    expect(await readdir(root)).toEqual([])
  })

  it('uses exact legacy mappings first and normalizes unknown names independently of archive layout', async () => {
    const { root, catalog, signal } = await skillFixture()
    await catalog.reconcileWithNativeCatalog(signal)
    const known = await catalog.prepareImport(zipBody({
      'requirement_externalScenario/SKILL.md': instructions('requirement_externalScenario'),
      'requirement_externalScenario/scripts/example.py': 'print(1)',
    }), undefined, signal)
    const custom = await catalog.prepareImport(zipBody({
      'SKILL.md': instructions('custom_legacySkill'),
      'skill.contract.json': '{"inputs":["chunks.json"],"outputs":["report"],"params":{}}',
    }), undefined, signal)
    expect(await readdir(root)).toEqual([])
    expect(known).toMatchObject({ kebabName: 'requirement-externalscenario', legacyId: 'requirement_externalScenario', existsOnDisk: false })
    expect(custom).toMatchObject({ kebabName: 'custom-legacy-skill', ioContract: { inputs: ['chunks.json'] } })
    await catalog.commitImport({ importId: known.importId, overwrite: false }, signal)
    await catalog.commitImport({ importId: custom.importId, overwrite: false }, signal)
    expect(await readdir(root)).toEqual(['custom-legacy-skill', 'requirement-externalscenario'])
    expect(await readFile(join(root, known.kebabName, 'SKILL.md'), 'utf8')).toMatch(/^name: requirement-externalscenario$/m)
    expect(await readFile(join(root, custom.kebabName, 'SKILL.md'), 'utf8')).toMatch(/^name: custom-legacy-skill$/m)
    expect(catalog.getTreeSnapshot().skillMeta).toEqual(expect.arrayContaining([
      expect.objectContaining({ skillName: known.kebabName, legacyId: 'requirement_externalScenario', folderId: 'dsl-generation' }),
    ]))
  })

  it('requires overwrite consent, rolls back a failed metadata write and leaves no backup directory after success', async () => {
    const { home, root, add, catalog, signal, metadata } = await skillFixture()
    await add('smoke-test')
    await catalog.reconcileWithNativeCatalog(signal)
    const prepare = () => catalog.prepareImport(zipBody({ 'SKILL.md': instructions('smokeTest', 'Replacement') }), undefined, signal)
    const first = await prepare()
    expect(first.existsOnDisk).toBe(true)
    await expect(catalog.commitImport({ importId: first.importId, overwrite: false }, signal))
      .rejects.toMatchObject({ code: MODELING_ERROR_CODES.CONFLICT })
    metadata.put.mockRejectedValueOnce(new Error('Storage unavailable'))
    await expect(catalog.commitImport({ importId: first.importId, overwrite: true }, signal)).rejects.toThrow('Storage unavailable')
    expect(await readdir(join(root, 'smoke-test'))).toEqual(['scripts', 'SKILL.md'])
    const second = await prepare()
    await catalog.commitImport({ importId: second.importId, overwrite: true }, signal)
    expect(await readdir(join(root, 'smoke-test'))).toEqual(['SKILL.md'])
    expect(await readFile(join(root, 'smoke-test', 'SKILL.md'), 'utf8')).toContain('Replacement')
    expect(await readdir(home)).toEqual(['skills'])
    await catalog.deleteSkill(skillNameSchema.parse('smoke-test'), signal)
    expect(await readdir(root)).toEqual([])
    expect(catalog.getTreeSnapshot().skillMeta).toEqual([])
  })
})
