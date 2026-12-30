/** Offline import regression suite. No real profiles, credentials or network resources. */
import { existsSync, realpathSync } from 'node:fs'
import { copyFile, cp, mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { constants, zstdCompressSync } from 'node:zlib'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { checkWebImport, importWebHome, verifyWebImport, webWorkspace } from '../scripts/import-web-home.ts'
import { inspectWebHome } from '../scripts/web-home.ts'
import { launchWeb } from '../scripts/launch-web.ts'
import { digest } from '../scripts/web-import-inventory.ts'
import { modelingDomainSpecs } from '../src/storage/domain-specs.ts'

vi.mock('node:fs/promises', async (original) => {
  const native = await original<typeof import('node:fs/promises')>()
  return { ...native, copyFile: vi.fn(native.copyFile) }
})

let root: string
let source: string
let target: string
let project: string
const registry = 'storages/workspace.json'
const asset = 'skills/test-skill/SKILL.md'

beforeEach(async () => {
  root = realpathSync.native(await mkdtemp(join(tmpdir(), 'modeling-import-')))
  source = join(root, 'source')
  target = join(root, 'web')
  project = join(root, 'project')
  await mkdir(project)
  await mkdir(join(source, 'storages'), { recursive: true })
  await mkdir(join(source, 'skills/test-skill'), { recursive: true })
  await writeFile(join(source, asset), 'private-skill-content')
  await writeFile(join(source, registry), JSON.stringify(fixture()))
})
afterEach(async () => {
  vi.mocked(copyFile).mockReset()
  await rm(root, { recursive: true, force: true })
})

/** @returns an empty initialized v3 catalog. */
function fixture() {
  return {
    unit: { name: 'workspace', version: 3 },
    global: {
      initialized: true, workspaceIds: ['w'], defaultWorkspaceId: 'w',
      archivedSessionIds: Array<string>(), pinnedSessionIds: Array<string>(),
    },
    tables: {
      workspaces: {
        w: { defaultEnvironmentId: 'e', title: 'Work', sessionIds: Array<string>(), createdAt: 'start', updatedAt: 'end' },
      },
      environments: { e: { resources: [{ kind: 'dir', path: project }] } },
    },
  }
}

/**
 * @param id - synthetic Session ID.
 * @param cwd - header workspace.
 * @returns log path under the selected copy set.
 */
async function log(id: string, cwd = project) {
  const dir = join('sessions', '--' + cwd.replace(/[:\\/]+/g, '-').replace(/^-+/, '') + '--', id)
  await mkdir(join(source, dir), { recursive: true })
  const rows = [
    { type: 'session', version: 4, id, createdAt: 1, cwd, isSeeded: false, delegationDepth: 0 },
    { type: 'turn/start', seq: 0, time: 2, data: { turn: 1 } },
    { type: 'turn/end', seq: 1, time: 3, data: { turn: 1, reason: { kind: 'completed' } } },
  ]
  const path = join(dir, 'session.v4.jsonl.zstd')
  await writeFile(join(source, path), Buffer.concat(rows.map(row => zstdCompressSync(JSON.stringify(row) + '\n', {
    params: { [constants.ZSTD_c_checksumFlag]: 1 },
  }))))
  return path
}

it('INV-01 imports all data groups, preserves ordered membership and independently restores a verified backup', async () => {
  const input = fixture()
  input.global.archivedSessionIds.push('a')
  input.global.pinnedSessionIds.push('b')
  input.tables.workspaces.w.sessionIds.push('b', 'a')
  const next = join(root, 'second')
  await mkdir(next)
  const data = {
    ...input, global: { ...input.global, workspaceIds: ['second', 'w'] },
    tables: {
      workspaces: { ...input.tables.workspaces, second: { ...input.tables.workspaces.w, sessionIds: ['c'], defaultEnvironmentId: 'f' } },
      environments: { ...input.tables.environments, f: { resources: [{ kind: 'dir', path: next }] } },
    },
  }
  await writeFile(join(source, registry), JSON.stringify(data))
  await writeFile(join(source, '.credentials.yaml'), 'private-credential')
  const paths = [await log('a'), await log('b'), await log('c', next)]
  await mkdir(join(source, 'attachments'))
  await writeFile(join(source, 'attachments/content'), 'opaque')
  for (const spec of Object.values(modelingDomainSpecs)) {
    await writeFile(join(source, 'storages', spec.name + '.json'), JSON.stringify({
      unit: { name: spec.name, version: spec.version }, global: null, tables: {},
    }))
  }
  const before = await readdir(root)
  const report = await checkWebImport(source)
  expect(await readdir(root)).toEqual(before)
  expect(await importWebHome(source, target)).toEqual(report)
  expect(Object.keys(report.domains)).toHaveLength(6)
  expect(report).toMatchObject({ logs: 3, workspace: { memberships: 3, workspaces: 2 }, skills: { files: 1 }, attachments: { files: 1 } })
  const manifest = await readFile(join(target, 'web-import.json'), 'utf8')
  expect(manifest).not.toContain('private')
  expect(manifest).not.toContain(root)
  expect(manifest).not.toContain('test-skill')
  expect(await readdir(target)).not.toContain('.credentials.yaml')
  expect(await readFile(join(source, registry), 'utf8')).toBe(JSON.stringify(data))
  expect(JSON.parse(await readFile(join(target, registry), 'utf8'))).toEqual(webWorkspace(data))
  expect(webWorkspace(data).global).toEqual(data.global)
  expect(webWorkspace(data).tables.workspaces.w?.sessionIds).toEqual(['b', 'a'])
  for (const path of [...paths, asset, 'attachments/content']) {
    expect(await readFile(join(target, path))).toEqual(await readFile(join(source, path)))
  }
  expect(inspectWebHome(target)).toBe('v2')
  const backup = join(root, 'backup')
  await cp(target, backup, { recursive: true, force: false, errorOnExist: true })
  await writeFile(join(target, asset), 'local edits')
  await expect(importWebHome(source, target)).rejects.toMatchObject({ code: 'EEXIST' })
  await expect(verifyWebImport(source, target)).rejects.toThrow(/副本/)
  await rename(target, join(root, 'preserved'))
  await cp(backup, target, { recursive: true, force: false, errorOnExist: true })
  await verifyWebImport(source, target)
  expect(inspectWebHome(target)).toBe('v2')
  expect(await readFile(join(root, 'preserved', asset), 'utf8')).toBe('local edits')
}, 30000)

it('INV-01 refuses broken references, pending operations, unknown versions and duplicate ownership', () => {
  const input = fixture()
  expect(() => webWorkspace({ ...input, unit: { name: 'workspace', version: 4 } })).toThrow()
  for (const change of [
    { pendingMutation: {} }, { workspaceIds: ['x'] }, { defaultWorkspaceId: 'x' }, { archivedSessionIds: ['a'] },
  ]) {
    expect(() => webWorkspace({ ...input, global: { ...input.global, ...change } })).toThrow()
  }
  input.tables.workspaces.w.sessionIds.push('a', 'a')
  expect(() => webWorkspace(input)).toThrow(/重复归属/)
  input.tables.workspaces.w.sessionIds.pop()
  input.global.archivedSessionIds.push('a')
  input.global.pinnedSessionIds.push('a')
  expect(() => webWorkspace(input)).toThrow(/冲突/)
  input.global.archivedSessionIds.pop()
  input.tables.workspaces.w.defaultEnvironmentId = 'missing'
  expect(() => webWorkspace(input)).toThrow(/引用/)
  input.tables.workspaces.w.defaultEnvironmentId = 'e'
  input.tables.environments.e.resources.push({ kind: 'dir', path: project })
  expect(() => webWorkspace(input)).toThrow()
})

it('INV-01 rejects offline paths, aliases, links and a destination inside the source', async () => {
  const input = fixture()
  const alias = join(root, 'alias')
  await symlink(project, alias, 'junction')
  for (const path of [join(root, 'missing'), alias]) {
    input.tables.environments.e.resources[0] = { kind: 'dir', path }
    expect(() => webWorkspace(input)).toThrow(/离线|链接/)
  }
  const valid = fixture()
  const other = process.platform === 'win32' ? project.toUpperCase() : join(project, '.')
  expect(() => webWorkspace({
    ...valid, global: { ...valid.global, workspaceIds: ['w', 'x'] },
    tables: {
      workspaces: { ...valid.tables.workspaces, x: { ...valid.tables.workspaces.w, defaultEnvironmentId: 'f' } },
      environments: { ...valid.tables.environments, f: { resources: [{ kind: 'dir', path: other }] } },
    },
  })).toThrow(/重复工作区目录/)
  await expect(importWebHome(source, join(source, 'web'))).rejects.toThrow(/源目录之外/)
  await symlink(project, join(source, 'skills/linked'), 'junction')
  await expect(importWebHome(source, target)).rejects.toThrow(/链接/)
  expect(existsSync(target)).toBe(false)
})

it('INV-01 rejects missing, unreadable and incorrectly bound logs without changing the registry', async () => {
  const input = fixture()
  input.tables.workspaces.w.sessionIds.push('a')
  await writeFile(join(source, registry), JSON.stringify(input))
  await expect(checkWebImport(source)).rejects.toThrow(/缺少.*a/)
  const path = await log('a', root)
  await expect(importWebHome(source, target)).rejects.toThrow(/归属/)
  await writeFile(join(source, path), 'invalid-private-message')
  await expect(importWebHome(source, target)).rejects.toThrow(/日志损坏/)
  expect(await readFile(join(source, registry), 'utf8')).toBe(JSON.stringify(input))
  expect(existsSync(target)).toBe(false)
}, 15000)

it('INV-01 checks every modeling domain independently and refuses corrupt immutable attachments', async () => {
  for (const spec of Object.values(modelingDomainSpecs)) {
    const file = join(source, 'storages', spec.name + '.json')
    const unit = { name: spec.name, version: spec.version }
    await writeFile(file, JSON.stringify({ unit: { ...unit, version: 2 }, tables: {} }))
    await expect(checkWebImport(source)).rejects.toThrow(spec.name)
    await writeFile(file, JSON.stringify({ unit, tables: { [Object.keys(spec.tables)[0] ?? '']: { bad: {} } } }))
    await expect(checkWebImport(source)).rejects.toThrow(/记录无效/)
    await rm(file)
  }
  const hash = digest('valid')
  const dir = join(source, 'attachments/v1/objects', hash.slice(0, 2))
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, hash), 'invalid')
  await expect(importWebHome(source, target)).rejects.toThrow(/附件/)
  expect(existsSync(target)).toBe(false)
})

it('INV-01 refuses a source writer and does not evict an unknown owner', async () => {
  await writeFile(source + '.lock', String(process.pid))
  await expect(importWebHome(source, target)).rejects.toThrow(/源目录/)
  expect(await readFile(source + '.lock', 'utf8')).toBe(String(process.pid))
  expect(existsSync(target)).toBe(false)
})

it('INV-01 blocks concurrent launch and import until cancellation, then safely retries', async () => {
  const controller = new AbortController()
  const native = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
  vi.mocked(copyFile).mockImplementationOnce(async (from, to, mode) => {
    await native.copyFile(from, to, mode)
    const stage = (await readdir(root)).find(name => name.startsWith('web.import-'))
    expect(stage).toBeDefined()
    expect(() => inspectWebHome(join(root, String(stage)))).toThrow(/导入未完成/)
    expect(existsSync(target)).toBe(false)
    await expect(launchWeb({ home: target, harness: root, bundle: root, args: [] })).rejects.toThrow(/目录锁/)
    await expect(importWebHome(source, target)).rejects.toThrow(/目录锁/)
    controller.abort(new Error('cancelled'))
  })
  await expect(importWebHome(source, target, controller.signal)).rejects.toThrow('cancelled')
  expect((await readdir(root)).some(name => name.startsWith('web'))).toBe(false)
  await importWebHome(source, target)
  expect(inspectWebHome(target)).toBe('v2')
})

it.each(['source', 'staged', 'added', 'collision', 'failure'])('INV-01 refuses a mid-copy change: %s', async (kind) => {
  const native = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
  vi.mocked(copyFile).mockImplementationOnce(async (from, to, mode) => {
    await native.copyFile(from, to, mode)
    if (kind === 'source') await writeFile(from, 'external change')
    if (kind === 'staged') await writeFile(to, 'partial write')
    if (kind === 'added') await writeFile(join(source, 'skills/new'), 'new')
    if (kind === 'collision') await mkdir(target)
    if (kind === 'failure') throw new Error('copy failed')
  })
  await expect(importWebHome(source, target)).rejects.toThrow(/源数据|源目录|副本|目标已存在|copy failed/)
  if (kind === 'collision') expect(await readdir(target)).toEqual([])
  else expect(existsSync(target)).toBe(false)
  expect((await readdir(root)).filter(name => name.includes('.import-'))).toEqual([])
  expect(await readFile(join(source, asset), 'utf8')).toBe(kind === 'source' ? 'external change' : 'private-skill-content')
})

it('INV-01 does not start a partially reserved POSIX target', async () => {
  await writeFile(target + '.publishing', '')
  expect(() => inspectWebHome(target)).toThrow(/导入未完成/)
  await expect(importWebHome(source, target)).rejects.toThrow(/发布中断/)
})
