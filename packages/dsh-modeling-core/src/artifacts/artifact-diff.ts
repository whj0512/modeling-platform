/** Comparisons of versioned DSL buffers and the itemizer's source document chunks. */
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { posix } from 'node:path'
import { createTwoFilesPatch } from 'diff'
import { snapshotIdSchema } from '@modeling/dsh-modeling-protocol'
import type { ModelingProjectRecord, ModelingRpcRequest, artifactDiffSnapshotSchema, ProjectSnapshotManifest } from '@modeling/dsh-modeling-protocol'
import type { z } from 'zod'
import { assertActivePath, managedPath, projectError } from '../projects/path-safety.ts'
import type { ProjectVersionStore } from '../projects/version-store.ts'
import { fileStatus, objectPath, readVerified } from '../projects/workspace-files.ts'
import { itemizerChunksIndexSchema, itemizerEntryPath } from '../templates/template-context.ts'
import { artifactDimension, isWorkbenchExcluded } from './workspace-index.ts'

type Selection = ModelingRpcRequest<'modeling.artifacts.getDiffSnapshot'>
type Snapshot = z.infer<typeof artifactDiffSnapshotSchema>
type ChunkChange = Snapshot['chunks'][number]
type BufferSource = (path: string) => Promise<Buffer | Uint8Array | undefined>

function side(root: string, manifest: ProjectSnapshotManifest | undefined, signal: AbortSignal): BufferSource {
  return async (path) => {
    assertActivePath(path)
    if (manifest !== undefined) {
      if (!Object.hasOwn(manifest.files, path)) return undefined
      const found = manifest.files[path]
      return found === undefined ? undefined : readVerified(objectPath(root, found.sha256), found, signal)
    }
    const target = managedPath(root, path)
    if (!(await fileStatus(target))?.isFile()) return undefined
    return readFile(target, { signal })
  }
}

function manifestId(value: string) {
  return /^snap-\d{4}-\d{2}-\d{2}t\d{2}-\d{2}-\d{2}-\d{3}z$/.test(value) ? snapshotIdSchema.parse(value) : undefined
}

function unified(left: string, right: string, before: Uint8Array | undefined, after: Uint8Array | undefined) {
  const decode = (bytes: Uint8Array | undefined) => bytes === undefined ? '' : new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  try {
    const patch = createTwoFilesPatch(
      before === undefined ? '/dev/null' : 'a/' + left, after === undefined ? '/dev/null' : 'b/' + right,
      decode(before), decode(after), '', '', { timeout: 1000 },
    )
    if (patch !== undefined) return patch
  } catch (error) {
    if (!(error instanceof TypeError)) throw error
    throw projectError('INVALID_INPUT', 'Expected UTF-8 text on both sides of the comparison')
  }
  throw projectError('CONFLICT', 'The text comparison exceeded its time limit')
}

function same(before: Uint8Array | undefined, after: Uint8Array | undefined): boolean {
  if (before === undefined || after === undefined) return before === after
  return Buffer.compare(before, after) === 0
}

async function loadChunks(read: BufferSource, path: string, manifest: ProjectSnapshotManifest | undefined, signal: AbortSignal) {
  const data = await read(path)
  const items = new Map<string, { path: string; signature: string }>()
  if (data === undefined) {
    if (manifest === undefined) throw projectError('NOT_FOUND', 'Chunk index is unavailable', { path })
    for (const [source, entry] of Object.entries(manifest.files)) {
      signal.throwIfAborted()
      if (/\.md$/i.test(source) && !isWorkbenchExcluded(source)) {
        items.set(source, { path: source, signature: entry.sha256 })
      }
    }
    return items
  }
  let payload: unknown
  try {
    payload = JSON.parse(new TextDecoder().decode(data))
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    throw projectError('INVALID_INPUT', 'Chunk index is not valid JSON', { path })
  }
  const index = itemizerChunksIndexSchema.safeParse(payload)
  if (!index.success) throw projectError('INVALID_INPUT', 'Chunk index does not match the itemizer format', { path })
  for (const chunk of index.data.chunks) {
    signal.throwIfAborted()
    const source = itemizerEntryPath(chunk)
    if (source === undefined || !/\.md$/i.test(source) || isWorkbenchExcluded(source)) continue
    const prefix = manifest === undefined ? posix.dirname(path) : '.'
    const local = posix.join(prefix, source)
    const bytes = await read(local)
    const { source_relative_path: _path, requirement_path: _segments, ...fields } = chunk
    const signature = createHash('sha256').update(JSON.stringify(fields)).update(bytes ?? '').digest('hex')
    const id = chunk.chunk_id ?? chunk.canonical_function_name ?? chunk.title
    if (items.has(id)) throw projectError('CONFLICT', 'Chunk index has a duplicate identity', { path, id })
    items.set(id, { path: local, signature })
  }
  return items
}

async function compareChunks(
  request: Selection, before: BufferSource, after: BufferSource,
  left: ProjectSnapshotManifest | undefined, right: ProjectSnapshotManifest | undefined, signal: AbortSignal,
): Promise<ChunkChange[]> {
  const [previous, current] = await Promise.all([
    loadChunks(before, left === undefined ? request.left : 'chunks.json', left, signal),
    loadChunks(after, right === undefined ? request.right : 'chunks.json', right, signal),
  ])
  const chunks: ChunkChange[] = []
  const added = new Map<string, string[]>()
  for (const [id, item] of current) {
    if (previous.has(id)) continue
    const candidates = added.get(item.signature) ?? []
    candidates.push(id)
    added.set(item.signature, candidates)
  }
  for (const [id, item] of previous) {
    signal.throwIfAborted()
    const candidate = current.get(id)
    if (candidate === undefined) {
      const matches = added.get(item.signature) ?? []
      const targetId = matches.length === 1 ? matches[0] : undefined
      const target = targetId === undefined ? undefined : current.get(targetId)
      if (target !== undefined && targetId !== undefined) {
        current.delete(targetId)
        added.delete(item.signature)
        chunks.push({ kind: 'renamed', before: item.path, after: target.path })
      } else chunks.push({ kind: 'removed', before: item.path })
    } else if (item.path !== candidate.path) {
      chunks.push({ kind: 'renamed', before: item.path, after: candidate.path })
    } else if (item.signature !== candidate.signature) {
      chunks.push({ kind: 'modified', before: item.path, after: candidate.path })
    }
  }
  for (const [id, item] of current) {
    if (!previous.has(id)) chunks.push({ kind: 'added', after: item.path })
  }
  return chunks
}

/**
 * Resolves the two sides of an artifact comparison under the project queue.
 * @param project - workspace owning any referenced paths or versions.
 * @param versions - immutable snapshot loader.
 * @param request - path/snapshot selection and comparison mode.
 * @param signal - project queue cancellation.
 * @returns file-level changes and typed chunk or text differences.
 */
export async function compareArtifacts(
  project: ModelingProjectRecord, versions: Pick<ProjectVersionStore, 'readSnapshot'>, request: Selection, signal: AbortSignal,
): Promise<Snapshot> {
  const root = project.workspaceRoot
  const leftId = manifestId(request.left)
  const rightId = manifestId(request.right)
  const [left, right] = await Promise.all([
    leftId === undefined ? undefined : versions.readSnapshot(project, leftId, signal),
    rightId === undefined ? undefined : versions.readSnapshot(project, rightId, signal),
  ])
  const before = side(root, left, signal)
  const after = side(root, right, signal)
  const comparison = { added: new Set<string>(), modified: new Set<string>(), removed: new Set<string>() }
  const documents: Snapshot['documents'][number][] = []
  const chunks = request.mode === 'chunks' ? await compareChunks(request, before, after, left, right, signal) : []
  for (const chunk of chunks) {
    if ((chunk.kind === 'renamed' || chunk.kind === 'removed') && chunk.before !== undefined) comparison.removed.add(chunk.before)
    if ((chunk.kind === 'renamed' || chunk.kind === 'added') && chunk.after !== undefined) comparison.added.add(chunk.after)
    if (chunk.kind === 'modified' && chunk.after !== undefined) comparison.modified.add(chunk.after)
  }

  if (request.mode === 'text') {
    const paths = new Set(left !== undefined && right !== undefined && request.relPath === undefined
      ? [...Object.keys(left.files), ...Object.keys(right.files)].filter(path => artifactDimension(path) !== undefined)
      : [request.relPath ?? (right === undefined ? request.right : request.left)])
    for (const path of paths) {
      signal.throwIfAborted()
      const previous = left === undefined ? request.left : path
      const current = right === undefined ? request.right : path
      if (left !== undefined && right !== undefined && left.files[path]?.sha256 === right.files[path]?.sha256) continue
      const [oldText, newText] = await Promise.all([before(previous), after(current)])
      if (oldText === undefined && newText === undefined && (left === undefined || right === undefined)) {
        throw projectError('NOT_FOUND', 'Neither text comparison input exists', { path })
      }
      if (same(oldText, newText)) continue
      const kind = oldText === undefined ? 'added' : newText === undefined ? 'removed' : 'modified'
      comparison[kind].add(path)
      const directory = posix.dirname(current)
      const feature = /^(externalscenarios|statecharts|dialogmaps)$/i.test(posix.basename(directory)) ? posix.dirname(directory) : directory
      const change = posix.join(feature, 'alignment_changes.md')
      const visible = right?.files[change] !== undefined || left?.files[change] !== undefined
        || (await fileStatus(managedPath(root, change)))?.isFile() === true
      documents.push({ relPath: path, unified: unified(previous, current, oldText, newText),
        ...(visible ? { alignmentChangesPath: change } : {}) })
    }
  }

  return {
    projectId: request.projectId, mode: request.mode, left: request.left, right: request.right, chunks, documents,
    comparison: { added: [...comparison.added], removed: [...comparison.removed], modified: [...comparison.modified] },
  }
}
