/** Read-only, bounded access to files owned by a native Skill package. */
import { constants } from 'node:fs'
import { lstat, open, readdir } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join } from 'node:path'
import type { SkillSummary } from '@deepseek-ai/dsh-skill'
import { relativePathSchema } from '@modeling/dsh-modeling-protocol'
import type { SkillName, SkillPackageEntry } from '@modeling/dsh-modeling-protocol'

import { isMissing, managedPath, pathKey, physicalPath, projectError } from '../projects/path-safety.ts'

const MAX_TEXT_BYTES = 2 * 1024 * 1024

/**
 * Returns a directory entry without following links or treating permission errors as absence.
 * @param path - native path to inspect.
 * @returns filesystem metadata, or undefined for a missing path.
 */
export async function statEntry(path: string) {
  try {
    return await lstat(path)
  } catch (error) {
    if (!isMissing(error)) throw error
    return undefined
  }
}

/**
 * Determines whether the native winner describes the managed single-level package.
 * @param root - platform Skill directory.
 * @param summary - native summary for the given name.
 * @param skillName - exact native identity.
 * @returns whether the winner belongs to this managed path.
 */
export function isManagedSummary(root: string, summary: SkillSummary, skillName: SkillName): boolean {
  return summary.source === 'user-dsh' && summary.path !== undefined
    && pathKey(summary.path) === pathKey(join(root, skillName, 'SKILL.md'))
}

/**
 * Resolves a managed entry under the physical Harness home with link checks.
 * @param root - platform Skill directory.
 * @param skillName - exact native directory name.
 * @returns native location suitable for package filesystem operations.
 */
export function managedSkillPath(root: string, skillName: SkillName): string {
  const canonicalRoot = join(physicalPath(dirname(root)), basename(root))
  return managedPath(canonicalRoot, skillName)
}

function instructionsPath(summary: SkillSummary | undefined): string | undefined {
  if (summary?.resourceBase?.kind !== 'directory') return undefined
  const instruction = summary.path
  return instruction !== undefined && isAbsolute(instruction) && pathKey(dirname(instruction)) === pathKey(summary.resourceBase.path)
    ? instruction : undefined
}

function packageRoot(root: string, summary: SkillSummary | undefined, instruction: string): string | undefined {
  const directory = dirname(instruction)
  // The provider also discovers loose Markdown files whose base is the shared search root.
  if (pathKey(directory) === pathKey(root)) return undefined
  return basename(instruction) === 'SKILL.md' && basename(directory) === summary?.name ? directory : undefined
}

/**
 * Lists safe package entries without following symbolic links. A native flat
 * Markdown Skill exposes its own instructions under the same logical name.
 * @param nativeRoot - Harness' shared user Skill directory.
 * @param summary - winning native Skill.
 * @param signal - request cancellation.
 * @returns a list of relative paths for the package browser.
 */
export async function listPackageFiles(
  nativeRoot: string, summary: SkillSummary | undefined, signal: AbortSignal,
): Promise<readonly SkillPackageEntry[]> {
  const instruction = instructionsPath(summary)
  if (instruction === undefined) return []
  const root = packageRoot(nativeRoot, summary, instruction)
  if (root === undefined) {
    return (await statEntry(instruction))?.isFile() === true ? [{ path: 'SKILL.md', kind: 'file' }] : []
  }
  const packageDirectory = root
  const entries: SkillPackageEntry[] = []
  async function visit(directory: string, path: string) {
    signal.throwIfAborted()
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const rel = path === '' ? entry.name : path + '/' + entry.name
      if (!relativePathSchema.safeParse(rel).success) continue
      if (entry.isDirectory()) {
        entries.push({ kind: 'directory', path: rel })
        await visit(managedPath(packageDirectory, rel), rel)
      } else if (entry.isFile()) {
        entries.push({ kind: 'file', path: rel })
      }
    }
  }
  await visit(dirname(managedPath(root, 'SKILL.md')), '')
  return entries.sort((a, b) => a.path.localeCompare(b.path))
}

/**
 * Reads UTF-8 text from a regular file with an upper size bound.
 * @param path - validated native file path.
 * @param signal - request cancellation.
 * @returns the decoded text.
 */
export async function readSkillText(path: string, signal: AbortSignal): Promise<string> {
  signal.throwIfAborted()
  const original = await statEntry(path)
  if (original?.isFile() !== true) throw projectError('NOT_FOUND', 'Skill file does not exist')
  if (original.size > MAX_TEXT_BYTES) throw projectError('INVALID_INPUT', 'Skill text exceeds the preview limit')
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const opened = await handle.stat()
    if (!opened.isFile() || opened.ino !== original.ino || opened.dev !== original.dev) {
      throw projectError('CONFLICT', 'Skill file changed during reading')
    }
    const bytes = Buffer.alloc(MAX_TEXT_BYTES + 1)
    let offset = 0
    while (offset < bytes.length) {
      signal.throwIfAborted()
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset)
      if (bytesRead === 0) break
      offset += bytesRead
    }
    if (offset > MAX_TEXT_BYTES || bytes.subarray(0, offset).includes(0)) {
      throw projectError('INVALID_INPUT', 'Skill file is too large or is not text')
    }
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, offset))
    } catch (error) {
      if (!(error instanceof TypeError)) throw error
      throw projectError('INVALID_INPUT', 'Skill file is not UTF-8 text')
    }
  } finally {
    await handle.close()
  }
}

/**
 * Reads a file scoped to the selected native package.
 * @param nativeRoot - Harness' shared user Skill directory.
 * @param summary - winning native Skill.
 * @param relativePath - portable package-relative path.
 * @param signal - request cancellation.
 * @returns the validated UTF-8 preview.
 */
export async function readPackageFile(
  nativeRoot: string, summary: SkillSummary | undefined, relativePath: string, signal: AbortSignal,
): Promise<string> {
  const instruction = instructionsPath(summary)
  if (instruction === undefined) throw projectError('NOT_FOUND', 'Skill package is unavailable')
  const root = packageRoot(nativeRoot, summary, instruction)
  if (root !== undefined) return readSkillText(managedPath(root, relativePath), signal)
  if (relativePath !== 'SKILL.md') throw projectError('NOT_FOUND', 'Skill file does not exist')
  return readSkillText(managedPath(dirname(instruction), basename(instruction)), signal)
}
