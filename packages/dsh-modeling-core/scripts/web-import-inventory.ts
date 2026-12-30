/** Read-only inventory of the specific data sets supported by the v3-to-v2 import. */
import { createHash } from 'node:crypto'
import { createReadStream, lstatSync } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import { readFile, readdir } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { modelingDomainSpecs } from '../src/storage/domain-specs.ts'
import { webWorkspace } from './web-import-catalog.ts'
import { assertStopped, decodeSession, sessionDirectory, verifyMembership } from './web-import-sessions.ts'

const domains = Object.values(modelingDomainSpecs)
const registry = 'storages/workspace.json'
const medium = z.strictObject({
  unit: z.strictObject({ name: z.string(), version: z.int() }),
  global: z.null().optional(),
  tables: z.record(z.string(), z.record(z.string().min(1), z.unknown())),
})

/**
 * @param bytes - opaque disk content.
 * @returns SHA-256 for the consistency check.
 */
export function digest(bytes: Buffer | string): string {
  return createHash('sha256').update(bytes).digest('hex')
}

/**
 * @param path - opaque artifact, possibly larger than a single Node buffer.
 * @returns digest without retaining attachment or Skill contents.
 */
async function hashFile(path: string): Promise<string> {
  const hash = createHash('sha256')
  await pipeline(createReadStream(path), hash)
  return hash.digest('hex')
}

/**
 * @param bytes - one JSON unit.
 * @param file - relative file name for a content-free diagnostic.
 * @returns decoded untrusted boundary value.
 */
function json(bytes: Buffer, file: string): unknown {
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch (error) {
    if (!(error instanceof Error)) throw error
    throw new Error('JSON 损坏：' + file)
  }
}

/**
 * @param spec - Host-owned storage declaration.
 * @param input - untrusted native storage unit.
 * @returns number of validated records.
 */
function validateDomain(spec: typeof domains[number], input: unknown): number {
  const parsed = medium.safeParse(input)
  if (!parsed.success || parsed.data.unit.name !== spec.name || parsed.data.unit.version !== spec.version) {
    throw new Error('建模存储结构或版本不兼容：' + spec.name)
  }
  let count = 0
  const tables = new Map(Object.entries(spec.tables))
  for (const [name, records] of Object.entries(parsed.data.tables)) {
    const table = tables.get(name)
    if (!table) throw new Error('建模存储存在未知表：' + spec.name)
    for (const [key, record] of Object.entries(records)) {
      if (!table.valueSchema.safeParse(record).success ||
        (name === 'runs' && !z.object({ runId: z.literal(key) }).safeParse(record).success)) {
        throw new Error('建模记录无效：' + spec.name + '/' + name)
      }
      count++
    }
  }
  return count
}

/**
 * @param root - source or staged directory.
 * @param name - slash-separated relative path.
 * @returns identity and change indicators, excluding access time modified by our own reads.
 */
function stamp(root: string, name: string) {
  const value = lstatSync(join(root, name), { bigint: true, throwIfNoEntry: false })
  if (!value) return undefined
  if (!value.isDirectory() && !value.isFile()) throw new Error('拒绝链接或特殊文件：' + name)
  if (value.isFile() && value.nlink !== 1n && !name.startsWith('attachments/')) throw new Error('拒绝硬链接：' + name)
  return { directory: value.isDirectory(), dev: value.dev, ino: value.ino, size: value.size, mtime: value.mtimeNs, ctime: value.ctimeNs }
}

/**
 * @param root - physical home.
 * @param staged - require an exact tree including no unexpected files.
 * @returns sorted names and identities. Source credentials, caches and unrelated domains are never read.
 */
async function inventory(root: string, staged: boolean) {
  const files = new Map<string, NonNullable<ReturnType<typeof stamp>>>()
  const allowed = new Set([registry, ...domains.map(spec => 'storages/' + spec.name + '.json')])
  const roots = ['attachments', 'sessions', 'skills', 'storages']
  async function visit(name: string): Promise<void> {
    const entry = stamp(root, name)
    if (!entry) throw new Error('导入期间文件消失：' + name)
    if (allowed.has(name) && entry.directory) throw new Error('存储单元必须是独立文件：' + name)
    files.set(name, entry)
    if (!entry.directory) return
    for (const part of (await readdir(join(root, name))).sort()) {
      const child = name + '/' + part
      if (name === 'storages' && !staged && !allowed.has(child)) {
        if (part.startsWith('modeling_') || allowed.has(child.replace(/\.lock$/, ''))) {
          throw new Error('未知建模存储或源写入锁：' + part)
        }
        continue
      }
      if (name === 'sessions' && part === 'session.lock') throw new Error('会话锁路径异常')
      if (name.startsWith('sessions/') && part === 'session.lock' && !staged) continue
      await visit(child)
    }
  }
  if (staged) {
    const extra = (await readdir(root)).filter(name => !roots.includes(name) && name !== 'web-import.json' && name !== '.importing')
    if (extra.length) throw new Error('暂存目录含额外条目')
  }
  for (const name of roots) {
    const entry = stamp(root, name)
    if (!entry) continue
    if (!entry.directory) throw new Error('应为独立目录：' + name)
    await visit(name)
  }
  if (files.get(registry)?.directory !== false) throw new Error('缺少工作区文件 ' + registry)
  return files
}

/**
 * @param root - canonical source directory.
 * @returns validated projection, source witnesses and a redacted report.
 */
export async function inspectSource(root: string) {
  const files = await inventory(root, false)
  const leases = new Set<string>()
  for (const name of files.keys()) {
    const dir = sessionDirectory(name)
    if (dir) leases.add(join(root, dir))
  }
  assertStopped(root, leases)
  const logs = new Map<string, ReturnType<typeof decodeSession>>()
  const units = new Map<string, number>()
  const hashes = new Map<string, string>()
  const catalog = await readFile(join(root, registry))
  const projected = webWorkspace(json(catalog, registry))
  const converted = JSON.stringify(projected, null, 2) + '\n'
  for (const [name, entry] of files) {
    if (entry.directory) continue
    const path = join(root, name)
    const structured = name.startsWith('storages/') || sessionDirectory(name)
    const bytes = name === registry ? catalog : structured ? await readFile(path) : undefined
    const hash = bytes ? digest(bytes) : await hashFile(path)
    hashes.set(name, hash)
    if (name === registry) continue
    if (bytes && name.startsWith('storages/')) {
      const spec = domains.find(item => item.name === basename(name, '.json'))
      if (!spec) throw new Error('未知建模存储')
      units.set(spec.name, validateDomain(spec, json(bytes, name)))
    } else if (bytes) {
      if (!name.endsWith('/session.v4.jsonl.zstd')) throw new Error('需要兼容的 v4 Zstandard 会话日志：' + name)
      const header = decodeSession(bytes, name)
      if (logs.has(header.id)) throw new Error('会话日志 ID 重复：' + header.id)
      logs.set(header.id, header)
    } else if (name.startsWith('attachments/')) {
      const object = /^attachments\/v1\/(?:file-objects|objects|files)\/([^/]+)\/([^/]+)/.exec(name)
      if (object && (object[1] !== hash.slice(0, 2) || object[2] !== hash)) throw new Error('附件内容校验失败：' + name)
    }
  }
  verifyMembership(projected, logs)
  if (!isDeepStrictEqual(files, await inventory(root, false))) throw new Error('预检期间源数据发生变化')
  const expected = new Map(hashes)
  expected.set(registry, digest(converted))
  const groups = ['sessions', 'attachments', 'skills'].map((group) => {
    const rows = [...hashes].filter(([name]) => name.startsWith(group + '/'))
    return [group, { files: rows.length, sha256: digest(JSON.stringify(rows)) }] as const
  })
  const report = {
    manifestVersion: 1, workspace: {
      sourceVersion: 3, targetVersion: 2, sourceSha256: digest(catalog), targetSha256: digest(converted),
      workspaces: projected.global.workspaceIds.length,
      memberships: Object.values(projected.tables.workspaces).reduce((n, row) => n + row.sessionIds.length, 0),
      archived: projected.global.archivedSessionIds.length, pinned: projected.global.pinnedSessionIds.length,
    },
    sessionVersion: 4, logs: logs.size, ...Object.fromEntries(groups),
    domains: Object.fromEntries(domains.map(spec => [spec.name, {
      version: spec.version, records: units.get(spec.name) ?? 0,
      sha256: hashes.get('storages/' + spec.name + '.json') ?? null,
    }] as const)),
  }
  return { files, hashes, expected, converted, leases, report }
}

/**
 * Compare every destination byte, then independently re-read the complete selected source.
 * @param source - canonical source path.
 * @param stage - independent candidate.
 * @param plan - immutable observations made before copying.
 */
export async function verifyCopy(source: string, stage: string, plan: Awaited<ReturnType<typeof inspectSource>>): Promise<void> {
  const staged = await inventory(stage, true)
  if (staged.size !== plan.files.size) throw new Error('副本文件数不匹配')
  for (const [name, original] of plan.files) {
    if (staged.get(name)?.directory !== original.directory) throw new Error('副本目录不匹配：' + name)
    if (!original.directory && await hashFile(join(stage, name)) !== plan.expected.get(name)) {
      throw new Error('副本校验失败：' + name)
    }
  }
  for (const [name, hash] of plan.hashes) {
    if (!isDeepStrictEqual(stamp(source, name), plan.files.get(name)) || await hashFile(join(source, name)) !== hash) {
      throw new Error('复制期间源数据发生变化：' + name)
    }
  }
  assertStopped(source, plan.leases)
  if (!isDeepStrictEqual(plan.files, await inventory(source, false))) throw new Error('复制期间源目录发生变化')
  if (!isDeepStrictEqual(staged, await inventory(stage, true))) throw new Error('校验期间副本发生变化')
}
