/** Web admission regressions. All directories and Host service instances are disposable. */
import { spawnSync } from 'node:child_process'
import { existsSync, realpathSync } from 'node:fs'
import { link, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { importWebHome } from '../scripts/import-web-home.ts'
import { launchWeb } from '../scripts/launch-web.ts'
import { inspectWebHome, withWebHome } from '../scripts/web-home.ts'
import { inspectHarness, verifyComposition, verifyPackages, verifyServices } from '../scripts/web-runtime.ts'

let root: string
let home: string
let file: string
beforeEach(async () => {
  root = realpathSync.native(await mkdtemp(join(tmpdir(), 'modeling-admission-')))
  home = join(root, 'web')
  file = join(home, 'storages/workspace.json')
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

/** @returns a v2 unit with one workspace and one session. */
function fixture() {
  return {
    unit: { name: 'workspace', version: 2 },
    global: { initialized: true, workspaceIds: ['w'] },
    tables: { workspaces: { w: {
      title: 'Example', path: root, sessionIds: ['s'], createdAt: 'start', updatedAt: 'end',
    } } },
  }
}

/** A nonexistent installation makes any attempt to enter Host resolution fail the expected-error assertion.
 * @returns launch against the deliberately absent installation.
 */
function launch() {
  return launchWeb({ home, harness: join(root, 'absent'), bundle: root, args: [] })
}

it('INV-01 admits first launch, v2, and a recoverable interrupted deletion', async () => {
  expect(inspectWebHome(home)).toBe('empty')
  await mkdir(join(home, 'storages'), { recursive: true })
  expect(inspectWebHome(home)).toBe('empty')
  const input = fixture()
  await writeFile(file, JSON.stringify(input))
  expect(inspectWebHome(home)).toBe('v2')
  const global = { ...input.global, workspaceIds: [], pendingMutation: { operation: 'delete', workspaceId: 'w' } }
  await writeFile(file, JSON.stringify({ ...input, global }))
  expect(inspectWebHome(home)).toBe('v2')
})

it('INV-01 rejects corrupt, unknown and mismatched storage before reaching the CLI and leaves all bytes intact', async () => {
  await mkdir(join(home, 'storages'), { recursive: true })
  const input = fixture()
  const cases = [
    ['{', /JSON/],
    ['{}', /文件头/],
    [JSON.stringify({ ...input, unit: { name: 'workspace', version: 3 } }), /v3.*v2/],
    [JSON.stringify({ ...input, unit: { name: 'workspace', version: 8 } }), /v8.*v2/],
    [JSON.stringify({ ...input, tables: { workspaces: {} } }), /v2 结构/],
    [JSON.stringify({ ...input, global: { initialized: true, workspaceIds: ['w', 'w'] } }), /v2 结构/],
    [JSON.stringify({ ...input, tables: { workspaces: { w: { defaultEnvironmentId: 'e' } } } }), /v2 结构/],
  ] as const
  for (const [contents, error] of cases) {
    await writeFile(file, contents)
    await expect(launch()).rejects.toThrow(error)
    expect(await readFile(file, 'utf8')).toBe(contents)
    expect(await readdir(home)).toEqual(['storages'])
    expect(existsSync(home + '.lock')).toBe(false)
  }
})

it('INV-01 refuses incomplete imports, linked roots, nested storage redirects and hardlinked files', async () => {
  const source = join(root, 'source')
  await mkdir(source)
  await symlink(source, home, 'junction')
  await expect(launch()).rejects.toThrow(/独立/)
  await rm(home, { recursive: true })
  await mkdir(home)
  await writeFile(join(home, '.importing'), '')
  await expect(launch()).rejects.toThrow(/导入未完成/)
  await rm(join(home, '.importing'))
  const storage = join(home, 'storages')
  await symlink(source, storage, 'junction')
  await expect(launch()).rejects.toThrow(/独立/)
  await rm(storage, { recursive: true })
  await mkdir(storage)
  const original = join(source, 'workspace.json')
  const contents = JSON.stringify(fixture())
  await writeFile(original, contents)
  await link(original, file)
  await expect(launch()).rejects.toThrow(/链接/)
  expect(await readFile(original, 'utf8')).toBe(contents)
})

it('INV-01 blocks both import and launch for the full lock lifetime and releases after errors', async () => {
  await withWebHome(home, async () => {
    await expect(launch()).rejects.toThrow(/目录锁/)
    await expect(importWebHome(join(root, 'absent'), home)).rejects.toThrow(/目录锁/)
    expect(await readFile(home + '.lock', 'utf8')).toBe(String(process.pid) + '\n')
    expect(existsSync(home)).toBe(false)
  })
  await expect(withWebHome(home, () => Promise.reject(new Error('failed boot')))).rejects.toThrow('failed boot')
  expect(existsSync(home + '.lock')).toBe(false)
})

it('INV-01 only takes over proven dead owners', async () => {
  const lock = home + '.lock'
  await writeFile(lock, 'unknown')
  await expect(launch()).rejects.toThrow(/目录锁/)
  expect(await readFile(lock, 'utf8')).toBe('unknown')
  const exited = spawnSync(process.execPath, ['-e', 'process.exitCode = 0'])
  expect(exited.status).toBe(0)
  await writeFile(lock, String(exited.pid) + '\n')
  await expect(withWebHome(home, dir => Promise.resolve(dir))).resolves.toBe(home)
  expect(await readdir(root)).toEqual([])
})

it('INV-01 checks the CLI installation, runtime package versions and Cordis before boot', async () => {
  const cli = join(root, 'apps/cli')
  await mkdir(join(cli, 'lib'), { recursive: true })
  await writeFile(join(cli, 'lib/bin.js'), 'throw new Error("unexpected boot")')
  await writeFile(join(cli, 'package.json'), JSON.stringify({
    name: '@deepseek-ai/dsh', version: '0.4.0-rc.1', exports: { './package.json': './package.json' },
  }))
  await expect(inspectHarness(root, home)).rejects.toThrow(/DSH CLI.*0.4.0-rc.1.*0.2.1-rc.3/)
  expect(existsSync(home)).toBe(false)
  const entries = ['dsh-app-boot', 'dsh-web-app', 'dsh-workspace', 'cordis'].map(name => ({
    name: '@deepseek-ai/' + name, packageDir: name, version: name === 'cordis' ? '4.0.5' : '0.2.1-rc.3',
  }))
  expect(verifyPackages({ entries })).toBe('dsh-workspace')
  for (const changed of entries) {
    expect(() => verifyPackages({ entries: entries.filter(item => item !== changed) })).toThrow(changed.name)
    expect(() => verifyPackages({
      entries: entries.map(item => item === changed ? { ...item, version: '9' } : item),
    })).toThrow(changed.name)
  }
})

it('INV-01 matches active picker configurations and blocks profile storage redirects', () => {
  const rows = [
    { id: 'storage-json', name: '@deepseek-ai/dsh-storage-json', config: { root: join(home, 'storages') } },
    { id: 'session-persistence-jsonl', name: '@deepseek-ai/dsh-session-persistence-jsonl',
      config: { root: { __jsExpr: "dshHomePath('sessions')" } } },
    { id: 'workspace', name: '@deepseek-ai/dsh-workspace' },
  ]
  const picker = { id: 'directory-picker', name: '@deepseek-ai/dsh-host-directory-picker-auto' }
  expect(verifyComposition(rows, home)).toBe(false)
  expect(verifyComposition([...rows, picker], home)).toBe(true)
  expect(verifyComposition([...rows, { ...picker, disabled: true }], home)).toBe(false)
  expect(() => verifyComposition(rows, root)).toThrow('storage-json')
  expect(() => verifyComposition(rows.slice(0, 2), home)).toThrow('工作区')
})

it('INV-01 requires live controllers even with a working picker backend and shuts down a partial boot', async () => {
  const required = ['workspaceRegistry', 'workspaceController', 'sessionController', 'directoryPicker', 'directoryPickerController']
  const services = new Map(required.map(name => [name, {}]))
  const shutdown = vi.fn()
  const host = { ctx: services, shutdown: { shutdown } }
  await expect(verifyServices(host, true)).resolves.toEqual(required)
  expect(shutdown).not.toHaveBeenCalled()
  for (const key of required) {
    services.delete(key)
    await expect(verifyServices(host, true)).rejects.toThrow(key)
    expect(shutdown).toHaveBeenLastCalledWith(1)
    services.set(key, {})
  }
  services.delete('directoryPickerController')
  await expect(verifyServices(host, false)).rejects.toThrow('directoryPickerController')
  services.delete('directoryPicker')
  await expect(verifyServices(host, false)).resolves.toEqual(required.slice(0, 3))
  expect(shutdown).toHaveBeenCalledTimes(required.length + 1)
})
