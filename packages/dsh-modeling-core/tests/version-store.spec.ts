/** REG-08 covers scoped recovery, durable audit and protected history. */
import { createHash } from 'node:crypto'
import { access, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  baselineIdSchema, MODELING_ERROR_CODES, runIdSchema, workflowIdSchema,
} from '@modeling/dsh-modeling-protocol'
import { describe, expect, it } from 'vitest'

import { projectFixture } from './project-fixture.ts'

const scope = { kind: 'project' } as const
const feature = { kind: 'feature', featureDir: '4在线音乐' } as const
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')
const write = async (path: string, bytes: string) => {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, bytes)
}

describe('REG-08 content-addressed project versions', () => {
  it('deduplicates unchanged bytes, diffs one feature and preserves outside files during rollback', async () => {
    const fixture = await projectFixture()
    const { root, projectId, signal, versions, projects } = fixture
    try {
      const model = join(root, feature.featureDir, 'Environment.dsl')
      const entry = join(root, feature.featureDir, '需求.md')
      const other = join(root, 'other', 'Environment.dsl')
      const extra = join(root, feature.featureDir, 'testcase.json')
      await write(model, 'old model\n')
      await write(entry, 'locked evidence')
      await write(other, 'another feature')
      await write(join(root, 'original.pdf'), 'original')
      await write(join(root, 'chunks.json'), '[]')
      await versions.archiveBaseline(projectId, baselineIdSchema.parse('v1'), ['4在线音乐/需求.md', 'original.pdf'], signal)
      const first = await versions.createSnapshot(projectId, 'manual', scope, signal)
      const pool = join(root, '.modeling/objects')
      const objects = (await readdir(pool, { recursive: true })).sort()
      await versions.createSnapshot(projectId, 'manual', scope, signal)
      expect((await readdir(pool, { recursive: true })).sort()).toEqual(objects)

      await write(model, 'new model\n')
      await write(extra, '{}')
      await write(other, 'outside edit')
      const second = await versions.createSnapshot(projectId, 'manual', feature, signal)
      expect(second.files['other/Environment.dsl']).toEqual(first.files['other/Environment.dsl'])
      const request = { projectId, leftId: first.snapshotId, rightId: second.snapshotId }
      expect(await versions.diffSnapshots(request, signal)).toEqual({
        added: ['4在线音乐/testcase.json'], removed: [], modified: ['4在线音乐/Environment.dsl'],
      })
      const diff = await versions.diffSnapshots({ ...request, relPath: '4在线音乐/Environment.dsl' }, signal)
      expect(diff.document?.unified).toContain('-old model\n+new model')
      const restored = await versions.rollbackSnapshot({ projectId, snapshotId: first.snapshotId, scope: feature }, signal)
      expect(await readFile(model, 'utf8')).toBe('old model\n')
      expect(await readFile(entry, 'utf8')).toBe('locked evidence')
      expect(await readFile(other, 'utf8')).toBe('outside edit')
      await expect(access(extra)).rejects.toMatchObject({ code: 'ENOENT' })
      const [audit] = projects.listAuditRecords(projectId)
      expect(audit).toMatchObject({
        category: 'rollback', decision: 'completed',
        details: { targetSnapshotId: first.snapshotId, restoredSnapshotId: restored.snapshotId, paths: ['4在线音乐/Environment.dsl', '4在线音乐/testcase.json'] },
      })
      const history = await versions.listSnapshots(projectId, feature.featureDir, signal)
      expect(history.find(item => item.snapshotId === audit?.details.protectionSnapshotId)).toMatchObject({
        trigger: 'manual-rollback', files: { '4在线音乐/Environment.dsl': { sha256: sha256('new model\n') } },
      })
      expect(projects.get(projectId).latestSnapshotId).toBe(restored.snapshotId)
      await expect(access(join(root, '.git'))).rejects.toMatchObject({ code: 'ENOENT' })

      await write(entry, 'externally altered')
      await expect(versions.rollbackSnapshot({ projectId, snapshotId: first.snapshotId, scope: feature }, signal))
        .rejects.toMatchObject({ code: MODELING_ERROR_CODES.ORIGINAL_BASELINE_IMMUTABLE })
      expect(await readFile(entry, 'utf8')).toBe('externally altered')
    } finally {
      await fixture.cleanup()
    }
  })

  it('retains live references while expiring old runs and removing orphaned object files', async () => {
    const fixture = await projectFixture(1)
    const { root, projectId, signal, versions } = fixture
    const file = join(root, 'model.dsl')
    const pool = join(root, '.modeling/objects')
    const object = (hash: string) => join(pool, hash.slice(0, 2), hash)
    const checkpoint = (run: string) => ({ runId: runIdSchema.parse(run), workflowId: workflowIdSchema.parse('wf'), workflowVersion: '1', sessionId: 's' })
    try {
      await write(join(root, 'original.pdf'), 'baseline only')
      await versions.archiveBaseline(projectId, baselineIdSchema.parse('v1'), ['original.pdf'], signal)
      await write(join(root, 'original.pdf'), 'outside modification')
      await write(file, 'old output')
      await versions.createSnapshot(projectId, 'post-align', scope, signal, checkpoint('old'))
      await write(file, 'current output')
      const current = await versions.createSnapshot(projectId, 'post-align', scope, signal, checkpoint('current'))
      const orphan = sha256('orphan')
      await write(object(orphan), 'orphan')
      expect(await versions.gcOrphanObjects(projectId, signal)).toBe(2)
      await expect(access(object(orphan))).rejects.toMatchObject({ code: 'ENOENT' })
      expect(await readFile(object(sha256('baseline only')), 'utf8')).toBe('baseline only')
      expect(await readFile(object(sha256('current output')), 'utf8')).toBe('current output')
      expect((await versions.listSnapshots(projectId, undefined, signal)).map(item => item.snapshotId)).toEqual([current.snapshotId])
    } finally {
      await fixture.cleanup()
    }
  })

  it('streams a new baseline to its own archive and switches only after staging is sealed', async () => {
    const fixture = await projectFixture()
    const { root, projectId, signal, versions, projects } = fixture
    const v1 = baselineIdSchema.parse('v1')
    const v2 = baselineIdSchema.parse('v2')
    const pdf = join(root, 'requirements.pdf')
    const md = join(root, feature.featureDir, '需求.md')
    try {
      await write(pdf, 'v1 PDF')
      await write(md, 'v1 requirement')
      await write(join(root, 'chunks.json'), '[1]')
      await write(join(root, 'MinerU.md'), 'raw extract')
      await write(join(root, feature.featureDir, 'Environment.dsl'), 'preserved')
      await versions.archiveBaseline(projectId, v1, ['requirements.pdf', '4在线音乐/需求.md', 'MinerU.md'], signal, ['MinerU.md'])
      expect(await readFile(join(root, '.modeling/baselines/v1/source/MinerU.md'), 'utf8')).toBe('raw extract')
      const body = new Blob(['v2 PDF']).stream()
      const draft = await versions.uploadBaseline({ projectId, baselineId: v2, filename: 'requirements.pdf' }, body, signal)
      expect(draft.lockedAt).toBeUndefined()
      expect(await readFile(pdf, 'utf8')).toBe('v1 PDF')
      await expect(versions.switchBaseline({ projectId, baselineId: v2 }, signal))
        .rejects.toMatchObject({ code: MODELING_ERROR_CODES.CONFLICT })
      await write(join(root, '.modeling/staging/v2/chunks.json'), '[2]')
      await write(join(root, '.modeling/staging/v2', feature.featureDir, '需求.md'), 'v2 requirement')
      await versions.archiveBaseline(projectId, v2, ['requirements.pdf', '4在线音乐/需求.md'], signal)
      expect(projects.get(projectId).activeBaselineId).toBe(v1)
      await versions.switchBaseline({ projectId, baselineId: v2 }, signal)
      expect(await readFile(pdf, 'utf8')).toBe('v2 PDF')
      expect(await readFile(md, 'utf8')).toBe('v2 requirement')
      expect(await readFile(join(root, feature.featureDir, 'Environment.dsl'), 'utf8')).toBe('preserved')
      expect(await readFile(join(root, '.modeling/baselines/v1/source/requirements.pdf'), 'utf8')).toBe('v1 PDF')
      expect(projects.listAuditRecords(projectId)[0]).toMatchObject({ category: 'baseline-switch', decision: 'completed' })
    } finally {
      await fixture.cleanup()
    }
  })

  it('detects both TTL and snapshot drift without contacting GraphDB', async () => {
    const fixture = await projectFixture()
    const { root, projectId, signal, versions, projects } = fixture
    const ttl = join(root, 'output/abox.ttl')
    try {
      expect(await versions.graphdbSyncStatus(projectId, signal)).toEqual({ status: 'never-synced' })
      await write(ttl, 'initial graph')
      await write(join(root, 'output/other.ttl'), 'unrelated graph export')
      const snapshot = await versions.createSnapshot(projectId, 'ttl-generated', scope, signal)
      await projects.recordGraphdbSync(projectId, {
        snapshotId: snapshot.snapshotId, ttlSha256: sha256('initial graph'), ttlPath: 'output/abox.ttl',
        repoId: 'test', repoUrl: 'http://localhost:7200',
        recordSchemaVersion: 1, syncedAt: snapshot.createdAt,
      }, signal)
      expect(await versions.graphdbSyncStatus(projectId, signal)).toMatchObject({ status: 'synced' })
      const synced = projects.get(projectId)
      await projects.save({ ...synced, graphdbConfig: { repoUrl: 'http://localhost:7200', repoId: '新目标' } })
      expect(await versions.graphdbSyncStatus(projectId, signal)).toMatchObject({ status: 'stale', driftReasons: ['destination'] })
      await projects.save(synced)
      await write(ttl, 'edited graph')
      expect((await versions.graphdbSyncStatus(projectId, signal)).driftReasons).toEqual(['local-model'])
      expect(await versions.graphdbSyncStatus(projectId, signal)).toMatchObject({ status: 'stale' })
      await write(ttl, 'initial graph')
      await versions.createSnapshot(projectId, 'manual', scope, signal)
      expect(await versions.graphdbSyncStatus(projectId, signal)).toMatchObject({ status: 'stale' })
    } finally {
      await fixture.cleanup()
    }
  })
})
