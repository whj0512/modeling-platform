/** Filesystem primitives for content-addressed workspace versions. */
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, readdir, readFile } from 'node:fs/promises'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import type { ProjectFileIndex, SnapshotScope } from '@modeling/dsh-modeling-protocol'

import { assertActivePath, isExcluded, isMissing, managedPath, projectError } from './path-safety.ts'

/** Write settings for platform-owned, private metadata. */
export const privateWrite = { mode: 0o600, dirMode: 0o700 }

/**
 * Lists an absent directory as empty without suppressing other filesystem failures.
 * @param path - verified directory path.
 * @returns current directory entries.
 */
export async function readDirectory(path: string) {
  try {
    return await readdir(path, { withFileTypes: true })
  } catch (error) {
    if (!isMissing(error)) throw error
    return []
  }
}

/**
 * Checks whether a path is present without following its last component.
 * @param path - verified native path.
 * @returns the entry status or undefined.
 */
export async function fileStatus(path: string) {
  try {
    return await lstat(path)
  } catch (error) {
    if (!isMissing(error)) throw error
    return undefined
  }
}

/**
 * Enumerates regular active files in deterministic order, ignoring links.
 * @param root - canonical workspace root.
 * @param prefix - project-relative directory, or empty for the workspace.
 * @param signal - cancellation for traversal.
 * @returns relative file paths.
 */
export async function* activeFiles(root: string, prefix: string, signal: AbortSignal): AsyncGenerator<string> {
  signal.throwIfAborted()
  const directory = prefix === '' ? root : managedPath(root, prefix)
  const entries = await readDirectory(directory)
  entries.sort((left, right) => left.name.localeCompare(right.name))
  for (const entry of entries) {
    signal.throwIfAborted()
    if (isExcluded(entry.name)) continue
    const path = prefix === '' ? entry.name : prefix + '/' + entry.name
    if (entry.isDirectory()) yield* activeFiles(root, path, signal)
    if (entry.isFile()) yield path
  }
}

/**
 * Checks whether a path is in the requested snapshot scope.
 * @param scope - full project or feature directory.
 * @param path - project-relative file path.
 * @returns whether this path belongs to the requested scope.
 */
export function inScope(scope: SnapshotScope, path: string): boolean {
  return scope.kind === 'project' || below(scope.featureDir, path)
}

/**
 * Compares portable path components using native case sensitivity.
 * @param prefix - portable directory path.
 * @param path - candidate portable path.
 * @returns whether the candidate equals or descends from the prefix.
 */
export function below(prefix: string, path: string): boolean {
  if (process.platform === 'win32') {
    prefix = prefix.toLowerCase()
    path = path.toLowerCase()
  }
  return path === prefix || path.startsWith(prefix + '/')
}

/**
 * Validates the selected feature scope and rejects file or symlink targets.
 * @param root - workspace root.
 * @param scope - requested snapshot scope.
 */
export async function validateScope(root: string, scope: SnapshotScope): Promise<void> {
  if (scope.kind === 'project') return
  assertActivePath(scope.featureDir)
  const state = await fileStatus(managedPath(root, scope.featureDir))
  if (state !== undefined && !state.isDirectory()) throw projectError('INVALID_INPUT', 'Feature scope must be a directory')
}

/**
 * Streams a file hash and byte count with request cancellation.
 * @param path - verified native file path.
 * @param signal - cancellation.
 * @returns content address and file size.
 */
export async function hashFile(path: string, signal: AbortSignal): Promise<ProjectFileIndex[string]> {
  const hash = createHash('sha256')
  let size = 0
  for await (const chunk of createReadStream(path, { signal })) {
    if (!(chunk instanceof Uint8Array)) throw new Error('Expected binary file bytes')
    hash.update(chunk)
    size += chunk.length
  }
  return { sha256: hash.digest('hex'), size }
}

/**
 * Resolves a content address in the workspace-local SHA-256 pool.
 * @param root - workspace root.
 * @param sha256 - validated content hash.
 * @returns verified object path.
 */
export function objectPath(root: string, sha256: string): string {
  return managedPath(root, '.modeling/objects/' + sha256.slice(0, 2) + '/' + sha256)
}

/**
 * Reads an object or source file and verifies it against the expected content.
 * @param path - verified native file path.
 * @param expected - content index entry.
 * @param signal - cancellation.
 * @returns bytes verified against the index.
 */
export async function readVerified(path: string, expected: ProjectFileIndex[string], signal: AbortSignal): Promise<Uint8Array> {
  const bytes = await readFile(path, { signal })
  if (bytes.length !== expected.size || createHash('sha256').update(bytes).digest('hex') !== expected.sha256) {
    throw projectError('CONFLICT', 'File content changed or does not match its version fingerprint')
  }
  return bytes
}

/**
 * Stores new file content in the pool, reusing bytes already present by hash.
 * @param root - workspace root that owns the pool.
 * @param path - verified native source file path.
 * @param signal - cancellation.
 * @returns the immutable content index entry.
 */
export async function capture(root: string, path: string, signal: AbortSignal): Promise<ProjectFileIndex[string]> {
  const entry = await hashFile(path, signal)
  const target = objectPath(root, entry.sha256)
  const present = await fileStatus(target)
  if (present !== undefined) {
    if (!present.isFile() || present.size !== entry.size) throw projectError('CONFLICT', 'Invalid content object entry')
  } else {
    const bytes = await readVerified(path, entry, signal)
    signal.throwIfAborted()
    await writeFileAtomic(target, bytes, privateWrite)
  }
  return entry
}
