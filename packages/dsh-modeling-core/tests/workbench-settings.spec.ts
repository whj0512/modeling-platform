/** Exercises guarded editor reads and durable per-project workflow limits. */
import { createHash } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { MODELING_ERROR_CODES, modelingProjectRecordSchema } from '@modeling/dsh-modeling-protocol'
import { readDsl, saveDsl } from '../src/transport/dsl-routes.ts'
import { updateConcurrency } from '../src/transport/project-routes.ts'
import { ConcurrencyPool } from '../src/workflows/concurrency-pool.ts'
import { projectFixture } from './project-fixture.ts'

describe('Workbench project controls', () => {
  it('preserves source bytes and refuses stale or non-DSL reads and writes', async () => {
    const { root, projects, projectId, signal, cleanup } = await projectFixture()
    try {
      const relPath = 'Environment.dsl'
      const text = '\ufeff// req: R-1\r\n'
      await writeFile(join(root, relPath), text)
      const file = await readDsl(projects, { projectId, relPath }, signal)
      expect(file).toEqual({ text, readOnly: false, sha256: createHash('sha256').update(text).digest('hex') })
      await expect(readDsl(projects, { projectId, relPath: 'secret.json' }, signal)).rejects.toMatchObject({ code: MODELING_ERROR_CODES.INVALID_INPUT })
      await expect(readDsl(projects, { projectId, relPath: '.modeling/Environment.dsl' }, signal)).rejects.toThrow()
      await writeFile(join(root, relPath), 'new')
      await expect(saveDsl(projects, { projectId, relPath, expectedSha256: file.sha256, dslText: text }, signal))
        .rejects.toMatchObject({ code: MODELING_ERROR_CODES.CONFLICT })
    } finally {
      await cleanup()
    }
  })

  it('REG-05 applies the saved limit to FIFO admissions', async () => {
    const { projects, projectId, signal, cleanup } = await projectFixture()
    try {
      const pool = new ConcurrencyPool(id => projects.get(id).maxConcurrency ?? 3, () => 8)
      await updateConcurrency(projects, { projectId, maxConcurrency: 1 }, signal)
      expect(modelingProjectRecordSchema.parse(projects.get(projectId)).maxConcurrency).toBe(1)
      const order: number[] = []
      let release = () => {}
      const gate = new Promise<void>((resolve) => { release = resolve })
      const first = pool.run(projectId, 's', signal, () => { order.push(1); return gate })
      const second = pool.run(projectId, 's', signal, async () => { order.push(2) })
      await Promise.resolve()
      expect(order).toEqual([1])
      release()
      await Promise.all([first, second])
      expect(order).toEqual([1, 2])
    } finally {
      await cleanup()
    }
  })
})
