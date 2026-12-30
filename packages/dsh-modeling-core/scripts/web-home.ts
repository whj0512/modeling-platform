/** Shared admission checks for the v2 Web launcher and one-time import. */
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { withFileLock } from '@deepseek-ai/dsh-atomic-write'
import { z } from 'zod'

const id = z.string().min(1)
const header = z.object({ unit: z.strictObject({ name: z.literal('workspace'), version: z.int() }) })
const state = z.strictObject({
  initialized: z.boolean(), workspaceIds: z.array(id), defaultWorkspaceId: id.optional(),
  archivedSessionIds: z.array(id).default([]), pinnedSessionIds: z.array(id).default([]),
  pendingMutation: z.strictObject({ operation: z.enum(['create', 'delete']), workspaceId: id }).optional(),
})
const registry = z.strictObject({
  unit: header.shape.unit,
  global: state,
  tables: z.strictObject({ workspaces: z.record(id, z.strictObject({
    title: z.string(), path: z.string().refine(isAbsolute), sessionIds: z.array(id),
    createdAt: z.string(), updatedAt: z.string(),
  })) }),
})

/**
 * The lock is outside the target so import and first launch cannot both initialize it.
 * Harness reclaims only a proven dead PID. Unknown owners block rather than being evicted by age.
 * @param destination - requested Web home.
 * @param task - exclusive operation including the entire host lifetime.
 * @returns operation result after releasing the lock.
 */
export async function withWebHome<T>(destination: string, task: (home: string) => Promise<T>): Promise<T> {
  const absolute = resolve(destination)
  const home = join(realpathSync.native(dirname(absolute)), basename(absolute))
  const lock = home + '.lock'
  const owner = lstatSync(lock, { throwIfNoEntry: false })
  if (owner && !owner.isFile()) throw new Error('Web 目录锁异常，请核查 ' + lock)
  let acquired = false
  try {
    return await withFileLock(home, async () => {
      acquired = true
      return await task(home)
    }, { waitMs: 0 })
  } catch (error) {
    if (acquired) throw error
    throw new Error('无法取得 Web 目录锁，请检查是否已有 Web 或导入进程、目录权限及锁文件 ' + lock, { cause: error })
  }
}

/**
 * Check membership against the Host's order, including recoverable pending creation/deletion.
 * @param input - parsed workspace unit.
 * @returns whether its records can be opened without conflicting ownership.
 */
function consistent(input: z.infer<typeof registry>): boolean {
  const { global, tables: { workspaces } } = input
  const order = new Set(global.workspaceIds)
  const pending = global.pendingMutation?.workspaceId
  if (order.size !== global.workspaceIds.length || (pending && order.has(pending))) return false
  for (const key of order) if (!Object.hasOwn(workspaces, key)) return false
  const paths = new Set<string>()
  const sessions = new Set<string>()
  for (const [key, record] of Object.entries(workspaces)) {
    if (key === pending) continue
    if (global.initialized && !order.has(key)) return false
    const path = process.platform === 'win32' ? resolve(record.path).toLowerCase() : resolve(record.path)
    if (paths.has(path)) return false
    paths.add(path)
    for (const session of record.sessionIds) {
      if (sessions.has(session)) return false
      sessions.add(session)
    }
  }
  return true
}

/**
 * Read before installation, never create or repair a registry. The host owns initial bootstrap.
 * @param home - canonical parent plus the reserved directory name.
 * @returns the detected schema or an uninitialized home.
 */
export function inspectWebHome(home: string): 'empty' | 'v2' {
  if (/\.import-[a-z0-9]{6}$/i.test(basename(home)) || lstatSync(home + '.publishing', { throwIfNoEntry: false })) {
    throw new Error('Web 导入未完成，请核查暂存目录或发布标记')
  }
  const directories = ['', 'storages', 'sessions', 'skills', 'attachments', 'profiles', 'profiles/web', 'profiles/web/node_modules']
  for (const name of directories) {
    const path = join(home, name)
    const entry = lstatSync(path, { throwIfNoEntry: false })
    if (entry && (!entry.isDirectory() || realpathSync.native(path) !== path)) {
      throw new Error('Web 数据目录必须是独立的真实目录，请检查链接或别名 ' + path)
    }
  }
  if (lstatSync(join(home, '.importing'), { throwIfNoEntry: false })) {
    throw new Error('Web 导入未完成，请先检查并保留不完整副本，再向新目录导入')
  }
  for (const name of ['package.json', 'cordis.yml', 'cordis.patch.yml', 'pnpm-workspace.yaml', 'pnpm-lock.yaml']) {
    const path = join(home, 'profiles/web', name)
    const entry = lstatSync(path, { throwIfNoEntry: false })
    if (entry && (!entry.isFile() || entry.nlink !== 1)) throw new Error('Web Profile 文件必须独立，请检查 ' + path)
  }
  const file = join(home, 'storages/workspace.json')
  const entry = lstatSync(file, { throwIfNoEntry: false })
  if (!entry) return 'empty'
  if (!entry.isFile() || entry.nlink !== 1) throw new Error('工作区文件不能是链接或目录 ' + file)
  let input: unknown
  const contents = readFileSync(file, 'utf8')
  try {
    input = JSON.parse(contents)
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    throw new Error('工作区 JSON 损坏，请从备份恢复 ' + file)
  }
  const meta = header.safeParse(input)
  if (!meta.success) throw new Error('工作区文件头无效，请从备份恢复 ' + file)
  const version = meta.data.unit.version
  if (version !== 2) {
    const hint = version === 3 ? '请保留源数据，向空目录执行 pnpm web:import' : '请使用匹配的宿主或恢复 v2 备份'
    throw new Error('工作区版本 v' + version + ' 与 Web 要求的 v2 不兼容。' + hint + '，切勿手改版本号。' + file)
  }
  const result = registry.safeParse(input)
  if (!result.success || !consistent(result.data)) throw new Error('工作区 v2 结构或归属无效，请从备份恢复 ' + file)
  return 'v2'
}
