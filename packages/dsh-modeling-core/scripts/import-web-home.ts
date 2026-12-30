/** Offline v3 to v2 projection. Publication is the only operation that makes a new Web home visible. */
import { constants, lstatSync } from 'node:fs'
import { copyFile, mkdir, mkdtemp, readFile, rename, rm, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { inspectWebHome, withWebHome } from './web-home.ts'
import { physicalDirectory } from './web-import-catalog.ts'
import { inspectSource, verifyCopy } from './web-import-inventory.ts'

export { webWorkspace } from './web-import-catalog.ts'

const manifest = 'web-import.json'
type Plan = Awaited<ReturnType<typeof inspectSource>>

/**
 * @param source - stopped source directory.
 * @returns only non-sensitive counts, versions and checksums.
 */
export async function checkWebImport(source: string) {
  return (await inspectSource(physicalDirectory(source))).report
}

/**
 * Compare an unstarted copy or restored backup against the original offline source.
 * @param source - original v3 directory.
 * @param destination - v2 copy, before its first launch.
 */
export async function verifyWebImport(source: string, destination: string): Promise<void> {
  const root = physicalDirectory(source)
  const target = physicalDirectory(destination)
  if (inspectWebHome(target) !== 'v2') throw new Error('缺少 v2 工作区')
  const entry = lstatSync(join(target, manifest))
  if (!entry.isFile() || entry.nlink !== 1) throw new Error('导入清单路径异常')
  const plan = await inspectSource(root)
  if (await readFile(join(target, manifest), 'utf8') !== JSON.stringify(plan.report, null, 2) + '\n') {
    throw new Error('导入清单与源数据不匹配')
  }
  await verifyCopy(root, target, plan)
}

/**
 * @param source - physical v3 root.
 * @param stage - private sibling of the reserved destination.
 * @param plan - paths already inspected, never a recursive copy of the whole home.
 * @param signal - cancellation before the publication boundary.
 */
async function stageCopy(source: string, stage: string, plan: Plan, signal?: AbortSignal): Promise<void> {
  for (const [name, entry] of plan.files) {
    signal?.throwIfAborted()
    const target = join(stage, name)
    if (entry.directory) await mkdir(target, { mode: 0o700 })
    else if (name === 'storages/workspace.json') await writeFile(target, plan.converted, { flag: 'wx', mode: 0o600 })
    else await copyFile(join(source, name), target, constants.COPYFILE_EXCL)
  }
  const report = JSON.stringify(plan.report, null, 2) + '\n'
  await writeFile(join(stage, manifest), report, { flag: 'wx', mode: 0o600 })
  await verifyCopy(source, stage, plan)
  if (await readFile(join(stage, manifest), 'utf8') !== report) throw new Error('导入清单校验失败')
}

/**
 * Refuse existing directories, files and broken symlinks even on systems that replace empty directories.
 * @param target - absolute destination.
 */
function requireAbsent(target: string): void {
  if (lstatSync(target, { throwIfNoEntry: false })) {
    throw Object.assign(new Error('目标已存在，禁止覆盖或合并：' + target), { code: 'EEXIST' })
  }
  if (lstatSync(target + '.publishing', { throwIfNoEntry: false })) throw new Error('上次发布中断，请先核查发布标记')
}

/**
 * Windows refuses directory replacement. POSIX reserves the empty target exclusively and renames over
 * that reservation. A crash in this window leaves an external marker that blocks first-use bootstrap.
 * @param stage - independently verified same-volume directory.
 * @param target - absent destination under the launcher lock.
 */
async function publish(stage: string, target: string): Promise<void> {
  requireAbsent(target)
  if (process.platform === 'win32') {
    await rename(stage, target)
    return
  }
  const marker = target + '.publishing'
  await writeFile(marker, '', { flag: 'wx', mode: 0o600 })
  try {
    await mkdir(target, { mode: 0o700 })
  } catch (error) {
    await unlink(marker)
    throw error
  }
  await rename(stage, target)
  await unlink(marker)
}

/**
 * @param source - existing stopped host directory, read only.
 * @param destination - new Web home with an existing parent.
 * @param signal - optional cancellation before publication.
 * @returns the verified anonymous manifest.
 */
export async function importWebHome(source: string, destination: string, signal?: AbortSignal) {
  const absolute = resolve(destination)
  const target = join(physicalDirectory(dirname(absolute)), basename(absolute))
  // Check containment before even creating the sibling lock in a possibly shared parent.
  const root = lstatSync(source, { throwIfNoEntry: false }) ? physicalDirectory(source) : resolve(source)
  const local = relative(root, target)
  if (!isAbsolute(local) && local !== '..' && !local.startsWith('..' + sep)) throw new Error('目标必须位于源目录之外')
  return await withWebHome(target, async (home) => {
    requireAbsent(home)
    signal?.throwIfAborted()
    const plan = await inspectSource(physicalDirectory(root))
    const stage = await mkdtemp(home + '.import-')
    try {
      await writeFile(join(stage, '.importing'), '', { flag: 'wx', mode: 0o600 })
      await stageCopy(root, stage, plan, signal)
      signal?.throwIfAborted()
      await unlink(join(stage, '.importing'))
      await publish(stage, home)
      return plan.report
    } catch (error) {
      await rm(stage, { recursive: true, force: true })
      throw error
    }
  })
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  const mode = args[0]?.startsWith('--') ? args.shift() : undefined
  const source = args[0] ?? (process.env.DSH_HOME?.trim() || join(homedir(), '.dsh'))
  const home = resolve(import.meta.dirname, '../../../.dsh-web')
  try {
    if (mode === '--verify' && args.length <= 2) {
      await verifyWebImport(source, args[1] ?? home)
      console.info('[modeling-web] 导入副本与源数据一致')
    } else if ((mode === undefined || mode === '--check') && args.length <= 1) {
      const report = mode === '--check' ? await checkWebImport(source) : await importWebHome(source, home)
      console.info(JSON.stringify(report, null, 2))
    } else {
      throw new Error('用法：pnpm web:import [--check | --verify] [源目录] [仅校验时可指定副本目录]')
    }
  } catch (error) {
    console.error('[modeling-web]', error instanceof Error ? error.message : '导入失败')
    process.exitCode = 1
  }
}
