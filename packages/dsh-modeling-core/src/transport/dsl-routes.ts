/** Authenticated DSL projection and serialized, guarded document saving. */
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join, posix, sep } from 'node:path'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import type { ModelingRpcRequest } from '@modeling/dsh-modeling-protocol'
import { dslToGraphJson } from '../dsl-converter/index.ts'
import { assertActivePath, containsPath, isMissing, managedPath, physicalPath, projectError } from '../projects/path-safety.ts'
import type { ModelingProjectService } from '../projects/project-service.ts'
import { fileStatus, hashFile } from '../projects/workspace-files.ts'
import type { ModelingHostTransport } from './rpc-bridge.ts'

/**
 * Resolves scenario environment context inside the same feature directory.
 * @param projects - workspace registration service.
 * @param request - projection request, with optional project-relative context.
 * @param signal - cancellation for filesystem access.
 * @returns visual model data with the automatically resolved path, when used.
 */
export async function projectDsl(
  projects: ModelingProjectService, request: ModelingRpcRequest<'modeling.dsl.toGraph'>, signal: AbortSignal,
) {
  const { projectId, dimension, filePath, dslText, environmentDsl } = request
  if (dimension !== 'ESD' || environmentDsl !== undefined || projectId === undefined || filePath === undefined) {
    return dslToGraphJson(dimension, dslText, environmentDsl)
  }
  assertActivePath(filePath)
  const directory = posix.dirname(filePath)
  const feature = posix.basename(directory).toLowerCase() === 'externalscenarios' ? posix.dirname(directory) : directory
  const environmentPath = posix.join(feature, 'Environment.dsl')
  return projects.run(projectId, signal, async (control) => {
    const source = managedPath(projects.get(projectId).workspaceRoot, environmentPath)
    const state = await fileStatus(source)
    if (!state?.isFile()) throw projectError('ENVIRONMENT_DSL_REQUIRED', 'The feature has no Environment.dsl', { environmentPath })
    let text: string
    try {
      text = await readFile(source, { encoding: 'utf8', signal: control })
    } catch (error) {
      if (!isMissing(error)) throw error
      throw projectError('ENVIRONMENT_DSL_REQUIRED', 'The feature has no Environment.dsl', { environmentPath })
    }
    return { ...dslToGraphJson(dimension, dslText, text), environmentPath }
  })
}

function writableDsl(projects: ModelingProjectService, projectId: ModelingRpcRequest<'modeling.dsl.saveFile'>['projectId'], relPath: string) {
  const root = projects.get(projectId).workspaceRoot
  const lexical = join(root, relPath)
  const denied = () => projectError('ORIGINAL_BASELINE_IMMUTABLE', 'The DSL target is read-only', { relPath })
  const protections = projects.protections()
  const isProtected = (path: string) => protections.some(item =>
    [item.metadata, ...item.readonlyPaths].some(entry => containsPath(entry, path) || containsPath(path, entry)))
  if (relPath.split('/').some(part => part.toLowerCase() === '.modeling') || isProtected(lexical)) throw denied()
  assertActivePath(relPath)
  if (!/\.dsl$/i.test(relPath)) throw projectError('INVALID_INPUT', 'Expected a DSL file path', { relPath })
  const physical = physicalPath(lexical)
  if (physical.split(sep).some(part => part.toLowerCase() === '.modeling')
    || isProtected(physical) || projects.partitionOf(projectId, relPath) === 'readonly-baseline') throw denied()
  return managedPath(root, relPath)
}

/**
 * Opens an existing project DSL with a hash over the original bytes, including BOM and CRLF.
 * @param projects - registered workspace owner.
 * @param request - relative DSL path.
 * @param signal - cancels queued reads and disk access.
 * @returns editor text, write protection and optimistic save precondition.
 */
export function readDsl(
  projects: ModelingProjectService, request: ModelingRpcRequest<'modeling.dsl.readFile'>, signal: AbortSignal,
) {
  const { projectId, relPath } = request
  return projects.run(projectId, signal, async (control) => {
    assertActivePath(relPath)
    if (!/\.dsl$/i.test(relPath)) throw projectError('INVALID_INPUT', 'Expected a DSL file path', { relPath })
    const path = managedPath(projects.get(projectId).workspaceRoot, relPath)
    if (!(await fileStatus(path))?.isFile()) throw projectError('NOT_FOUND', 'DSL file not found', { relPath })
    const bytes = await readFile(path, { signal: control })
    let text: string
    try {
      text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
    } catch (_error) {
      throw projectError('INVALID_INPUT', 'Expected UTF-8 DSL text', { relPath })
    }
    const readOnly = projects.partitionOf(projectId, relPath) === 'readonly-baseline'
      || projects.protections().some(item => [item.metadata, ...item.readonlyPaths].some(entry => containsPath(entry, path)))
    return { text, readOnly, sha256: createHash('sha256').update(bytes).digest('hex') }
  })
}

/**
 * Atomically replaces a mutable DSL file if the expected content is still current.
 * @param projects - workspace registry and serialized operation owner.
 * @param request - path, exact editor buffer and optional hash.
 * @param signal - request cancellation prior to commit.
 * @returns a receipt for the bytes committed to the project.
 */
export function saveDsl(
  projects: ModelingProjectService, request: ModelingRpcRequest<'modeling.dsl.saveFile'>, signal: AbortSignal,
) {
  const { projectId, relPath, expectedSha256, dslText } = request
  return projects.run(projectId, signal, async (control) => {
    const path = writableDsl(projects, projectId, relPath)
    const state = await fileStatus(path)
    if (state !== undefined && !state.isFile()) throw projectError('INVALID_INPUT', 'Expected a regular DSL file', { relPath })
    if (expectedSha256 !== undefined) {
      const current = state === undefined ? undefined : await hashFile(path, control).catch((error: unknown) => {
        if (isMissing(error)) return undefined
        throw error
      })
      if (current?.sha256 !== expectedSha256) throw projectError('CONFLICT', 'DSL contents changed since the editor opened', { relPath })
    }
    const bytes = Buffer.from(dslText, 'utf8')
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    control.throwIfAborted()
    await writeFileAtomic(writableDsl(projects, projectId, relPath), bytes, { mode: state?.mode ?? 0o644 })
    return { relPath, sha256, savedAt: new Date().toISOString() }
  })
}

/**
 * Attaches DSL operations to the authenticated Host transport.
 * @param transport - route and lifecycle owner.
 * @param projects - project service.
 */
export function registerDslRoutes(transport: ModelingHostTransport, projects: ModelingProjectService): void {
  transport.register('modeling.dsl.readFile', (request, { signal }) => readDsl(projects, request, signal))
  transport.register('modeling.dsl.toGraph', (request, { signal }) => projectDsl(projects, request, signal))
  transport.register('modeling.dsl.saveFile', (request, { signal }) => saveDsl(projects, request, signal))
}
