/** Convert a stopped, single-directory v3 registry without reassigning workspace or session identities. */
import { lstatSync, realpathSync } from 'node:fs'
import { dirname, isAbsolute, resolve } from 'node:path'
import { z } from 'zod'

const id = z.string().min(1)
const catalog = z.strictObject({
  unit: z.strictObject({ name: z.literal('workspace'), version: z.literal(3) }),
  global: z.strictObject({
    initialized: z.literal(true), workspaceIds: z.array(id), defaultWorkspaceId: id.optional(),
    archivedSessionIds: z.array(id), pinnedSessionIds: z.array(id),
  }),
  tables: z.strictObject({
    workspaces: z.record(id, z.strictObject({
      title: z.string(), sessionIds: z.array(id), createdAt: z.string(), updatedAt: z.string(),
      defaultEnvironmentId: id,
    })),
    environments: z.record(id, z.object({
      pendingMutation: z.never().optional(),
      resources: z.tuple([z.strictObject({ kind: z.literal('dir'), path: z.string().refine(isAbsolute) })]),
    })),
  }),
})

/**
 * Expand short names and case before comparing identities. A junction in any component is ambiguous.
 * @param path - existing physical directory.
 * @returns native spelling accepted by the workspace registry.
 */
export function physicalDirectory(path: string): string {
  const absolute = resolve(path)
  for (let dir = absolute; ; dir = dirname(dir)) {
    const entry = lstatSync(dir, { throwIfNoEntry: false })
    if (entry?.isSymbolicLink()) throw new Error('目录包含链接或联接点：' + dir)
    if (!entry?.isDirectory()) throw new Error('目录离线、不存在或不可访问：' + dir)
    if (dirname(dir) === dir) break
  }
  return realpathSync.native(absolute)
}

/**
 * @param path - canonical native path.
 * @returns platform comparison key.
 */
export function directoryKey(path: string): string {
  return process.platform === 'win32' ? path.toLowerCase() : path
}

/**
 * @param input - decoded workspace.json from a stopped source host.
 * @returns a v2 unit with the original order, membership, pin and archive state.
 */
export function webWorkspace(input: unknown) {
  const parsed = catalog.safeParse(input)
  if (!parsed.success) throw new Error('需要已初始化、无未完成变更且每个环境只有一个绝对目录的 v3 工作区')
  const { global, tables } = parsed.data
  const order = new Set(global.workspaceIds)
  const paths = new Set<string>()
  const sessions = new Set<string>()
  const environments = new Set<string>()
  const entries = Object.entries(tables.workspaces)
  if (order.size !== global.workspaceIds.length || order.size !== entries.length) throw new Error('工作区顺序重复或不完整')
  if (global.defaultWorkspaceId && !order.has(global.defaultWorkspaceId)) throw new Error('默认工作区引用不存在')
  const workspaces = Object.fromEntries(entries.map(([key, { defaultEnvironmentId, ...record }]) => {
    if (!order.has(key) || !Object.hasOwn(tables.environments, defaultEnvironmentId)) {
      throw new Error('工作区或环境引用不存在：' + key)
    }
    const environment = tables.environments[defaultEnvironmentId]
    if (!environment || environments.has(defaultEnvironmentId)) throw new Error('环境重复归属：' + key)
    environments.add(defaultEnvironmentId)
    const path = physicalDirectory(environment.resources[0].path)
    const identity = directoryKey(path)
    if (paths.has(identity)) throw new Error('重复工作区目录：' + path)
    paths.add(identity)
    for (const session of record.sessionIds) {
      if (sessions.has(session)) throw new Error('会话重复归属：' + session)
      sessions.add(session)
    }
    return [key, { ...record, path }] as const
  }))
  if (environments.size !== Object.keys(tables.environments).length) throw new Error('存在未关联工作区的环境')
  const flags = new Set<string>()
  for (const session of [...global.archivedSessionIds, ...global.pinnedSessionIds]) {
    if (!sessions.has(session) || flags.has(session)) throw new Error('置顶或归档引用不存在、重复或冲突：' + session)
    flags.add(session)
  }
  return { unit: { name: 'workspace', version: 2 }, global, tables: { workspaces } }
}
