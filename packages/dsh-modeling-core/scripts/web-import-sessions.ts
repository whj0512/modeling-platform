/** Offline session diagnostics for the pinned JSONL backend. No log repair or migration is performed. */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { closeSync, lstatSync, openSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'
import { sessionFormatCatalog } from '@deepseek-ai/dsh-session-format-catalog'
import { directoryKey, physicalDirectory } from './web-import-catalog.ts'
import type { webWorkspace } from './web-import-catalog.ts'

type Header = ReturnType<typeof sessionFormatCatalog.createRestore>['header']

/** Probe the same local kernel names as Harness without creating a lock or acquiring a writer handle. */
const probe = [
  "$ErrorActionPreference = 'Stop'",
  'foreach ($name in [Console]::In.ReadToEnd().Split([char]10)) {',
  '  $handle = $null',
  '  if ([System.Threading.Semaphore]::TryOpenExisting($name, [ref]$handle)) { $handle.Dispose(); exit 2 }',
  '}',
].join('\n')

/**
 * @param root - source DSH_HOME.
 * @param directories - physical session directories, including retained generations.
 */
export function assertStopped(root: string, directories: ReadonlySet<string>): void {
  for (const lock of [root + '.lock', join(root, '.importing'), join(root, 'storages/workspace.json.lock')]) {
    if (lstatSync(lock, { throwIfNoEntry: false })) throw new Error('源目录存在写入锁或导入标记，请先停服并核查：' + lock)
  }
  if (directories.size === 0) return
  const paths = Array.from(directories, dir => resolve(dir, 'session.lock'))
  if (process.platform === 'win32') {
    const input = paths.map(path => 'Local\\dsh-session-lock-' +
      createHash('sha256').update(path.toLowerCase()).digest('hex')).join('\n')
    const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', probe], {
      input, windowsHide: true, timeout: 15000,
    })
    if (result.status === 2) throw new Error('源会话仍有写入者，请关闭宿主再导入')
    if (result.status !== 0) throw new Error('无法检查源会话写锁，已停止导入')
    return
  }
  for (const path of paths) {
    const entry = lstatSync(path, { throwIfNoEntry: false })
    if (!entry) continue
    if (!entry.isFile()) throw new Error('源会话锁文件异常')
    const fd = openSync(path, 'r')
    try {
      const result = spawnSync('flock', ['--nonblock', '--exclusive', '3'], { stdio: ['ignore', 'ignore', 'ignore', fd] })
      if (result.status !== 0) throw new Error('源会话正在写入或无法使用 flock 检查，已停止导入')
    } finally {
      closeSync(fd)
    }
  }
}

/**
 * The JSONL reader requires an independently decodable first frame containing exactly the header.
 * @param buffer - physical session file.
 * @returns end of the first Zstandard frame, including its optional checksum.
 */
function headerEnd(buffer: Buffer): number {
  if (buffer.readUInt32LE(0) !== 0xfd2fb528) throw new Error('Invalid Zstandard frame')
  const flags = buffer.readUInt8(4)
  const dictionary = flags & 3
  const size = flags >>> 6
  const single = (flags & 32) !== 0
  let cursor = 5 + (single ? 0 : 1) + (dictionary === 3 ? 4 : dictionary) + (size ? 1 << size : Number(single))
  for (;;) {
    const block = buffer.readUIntLE(cursor, 3)
    cursor += 3 + ((block & 6) === 2 ? 1 : block >>> 3)
    if (block & 1) return cursor + ((flags & 4) !== 0 ? 4 : 0)
  }
}

/**
 * @param bytes - compressed bytes of one committed log.
 * @param file - relative log path for diagnostics.
 * @returns logical header after strict event and relationship validation.
 */
export function decodeSession(bytes: Buffer, file: string): Header {
  try {
    const split = headerEnd(bytes)
    const decoder = new TextDecoder('utf-8', { fatal: true })
    const header = decoder.decode(zstdDecompressSync(bytes.subarray(0, split)))
    if (!header.endsWith('\n') || header.indexOf('\n') !== header.length - 1) throw new Error('Invalid header frame')
    const raw: unknown = JSON.parse(header)
    if (sessionFormatCatalog.readHeader(raw).status !== 'current') throw new Error('Mismatched session generation')
    const result = sessionFormatCatalog.createRestore(raw, { recovery: 'strict', validation: 'current' })
    const id = result.header.id
    const unsafe = id === '.' || id === '..' ? /\./g : /[^a-zA-Z0-9._-]/g
    const segment = id.replace(unsafe, char => '~' + char.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0'))
    if (basename(dirname(file)) !== segment) throw new Error('Session ID does not match its directory')
    if (split < bytes.length) {
      const body = decoder.decode(zstdDecompressSync(bytes.subarray(split)))
      if (!body.endsWith('\n')) throw new Error('Incomplete session')
      for (const line of body.slice(0, -1).split('\n')) result.decodeRow(JSON.parse(line))
    }
    return result.finish().header
  } catch (error) {
    if (!(error instanceof Error)) throw error
    // Native codec errors may quote the private message that failed validation.
    throw new Error('会话日志损坏或与当前宿主不兼容：' + file)
  }
}

/**
 * @param workspace - v2 projection with preserved member order.
 * @param logs - current logs keyed by decoded Session ID.
 */
export function verifyMembership(workspace: ReturnType<typeof webWorkspace>, logs: ReadonlyMap<string, Header>): void {
  const missing: string[] = []
  for (const record of Object.values(workspace.tables.workspaces)) {
    for (const id of record.sessionIds) {
      const header = logs.get(id)
      if (!header) {
        missing.push(id)
        continue
      }
      if (!header.cwd || header.origin === 'subagent' ||
        directoryKey(physicalDirectory(header.cwd)) !== directoryKey(record.path)) {
        throw new Error('会话目录或归属与工作区不符：' + id)
      }
    }
  }
  if (missing.length) throw new Error('缺少工作区会话日志：' + missing.join(', '))
}

/**
 * @param file - relative path within the selected copy set.
 * @returns the parent directory of a native log, if present.
 */
export function sessionDirectory(file: string): string | undefined {
  return /^sessions\/[^/]+\/[^/]+\/session(?:\.v\d+)?\.jsonl(?:\.zstd)?$/.test(file) ? dirname(file) : undefined
}
