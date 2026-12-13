/** Stores immutable baselines and content-addressed snapshots without changing the active layout. */
import { createHash, randomBytes } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, readFile, rename, rm } from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { createTwoFilesPatch } from 'diff'
import {
  baselineArchiveManifestSchema, projectSnapshotManifestSchema, sha256Schema, snapshotIdSchema,
} from '@modeling/dsh-modeling-protocol'
import type {
  BaselineArchiveManifest, BaselineId, BaselineUploadQuery, GraphdbSyncStatus, ModelingProjectRecord,
  ModelingRpcRequest, ProjectBaseline, ProjectFileIndex, ProjectId, ProjectSnapshotManifest, SnapshotDiffResult, SnapshotId, SnapshotScope,
} from '@modeling/dsh-modeling-protocol'

import { assertActivePath, containsPath, isMissing, managedPath, projectError } from './path-safety.ts'
import type { ModelingProjectService } from './project-service.ts'
import { activeFiles, below, capture, fileStatus, hashFile, inScope, objectPath, privateWrite, readDirectory, readVerified, validateScope } from './workspace-files.ts'

type Entry = ProjectFileIndex[string]
interface Change {
  readonly path: string
  readonly before: Entry | undefined
  readonly after: Entry | undefined
}

const snapshotsDir = '.modeling/snapshots'
const baselinesDir = '.modeling/baselines'
const objectsDir = '.modeling/objects'
const projectScope = { kind: 'project' } as const

function snapshotPath(root: string, id: SnapshotId): string {
  return managedPath(root, snapshotsDir + '/' + id + '.json')
}

function baselinePath(id: BaselineId): string {
  return baselinesDir + '/' + id
}

function diffPaths(before: ProjectFileIndex, after: ProjectFileIndex): Change[] {
  const left = new Map(Object.entries(before))
  const right = new Map(Object.entries(after))
  return [...new Set([...left.keys(), ...right.keys()])].sort().flatMap((path) => {
    const old = left.get(path)
    const next = right.get(path)
    return old?.sha256 === next?.sha256 ? [] : [{ path, before: old, after: next }]
  })
}

async function readJson(path: string, signal: AbortSignal): Promise<unknown> {
  return JSON.parse(await readFile(path, { encoding: 'utf8', signal }))
}

async function readArchive(root: string, baselineId: BaselineId, signal: AbortSignal): Promise<BaselineArchiveManifest> {
  const archive = baselineArchiveManifestSchema.parse(await readJson(
    managedPath(root, baselinePath(baselineId) + '/archive.json'), signal,
  ))
  if (archive.baselineId !== baselineId) throw projectError('CONFLICT', 'Baseline archive identity mismatch')
  return archive
}

function nextSnapshotTime(previous: ProjectSnapshotManifest | undefined): Date {
  return new Date(Math.max(Date.now(), previous === undefined ? 0 : Date.parse(previous.createdAt) + 1))
}

function textContent(bytes: Uint8Array): string | undefined {
  const text = Buffer.from(bytes).toString('utf8')
  return text.includes('\u0000') || !Buffer.from(text).equals(bytes) ? undefined : text
}

/** Serializes IO with its workspace record and owns baseline and snapshot disk state. */
export class ProjectVersionStore {
  /**
   * Binds version operations to native storage ownership.
   * @param projects - project and audit persistence.
   * @param retainRecentRuns - number of recent workflow runs kept during GC.
   */
  constructor(private readonly projects: ModelingProjectService, private readonly retainRecentRuns = 20) {}

  /**
   * Loads a validated immutable snapshot manifest from the workspace.
   * @param project - owner of the snapshot.
   * @param id - stored snapshot identifier.
   * @param signal - read cancellation.
   * @returns the verified manifest.
   */
  async readSnapshot(project: ModelingProjectRecord, id: SnapshotId, signal: AbortSignal): Promise<ProjectSnapshotManifest> {
    let raw: unknown
    try {
      raw = await readJson(snapshotPath(project.workspaceRoot, id), signal)
    } catch (error) {
      if (!isMissing(error)) throw error
      throw projectError('NOT_FOUND', 'Snapshot does not exist', { snapshotId: id })
    }
    const manifest = projectSnapshotManifestSchema.parse(raw)
    if (manifest.projectId !== project.projectId || manifest.snapshotId !== id) {
      throw projectError('CONFLICT', 'Snapshot manifest identity mismatch', { snapshotId: id })
    }
    return manifest
  }

  private async snapshots(project: ModelingProjectRecord, signal: AbortSignal): Promise<ProjectSnapshotManifest[]> {
    const result: ProjectSnapshotManifest[] = []
    const entries = await readDirectory(managedPath(project.workspaceRoot, snapshotsDir))
    for (const entry of entries) {
      signal.throwIfAborted()
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue
      const id = snapshotIdSchema.parse(basename(entry.name, '.json'))
      result.push(await this.readSnapshot(project, id, signal))
    }
    return result.sort((left, right) => right.snapshotId.localeCompare(left.snapshotId))
  }

  private async snapshot(
    project: ModelingProjectRecord, trigger: ProjectSnapshotManifest['trigger'],
    scope: SnapshotScope, signal: AbortSignal, provenance?: ProjectSnapshotManifest['provenance'],
  ): Promise<ProjectSnapshotManifest> {
    const root = project.workspaceRoot
    await validateScope(root, scope)
    const parent = project.latestSnapshotId === undefined ? undefined : await this.readSnapshot(project, project.latestSnapshotId, signal)
    const feature = scope.kind === 'feature' && parent !== undefined
    const files = new Map(feature ? Object.entries(parent.files).filter(([path]) => !inScope(scope, path)) : [])
    for await (const path of activeFiles(root, feature ? scope.featureDir : '', signal)) {
      files.set(path, await capture(root, managedPath(root, path), signal))
    }
    const createdAt = nextSnapshotTime(parent).toISOString()
    const snapshotId = snapshotIdSchema.parse('snap-' + createdAt.replace(/[:.]/g, '-').toLowerCase())
    const manifest: ProjectSnapshotManifest = {
      recordSchemaVersion: 1, projectId: project.projectId, baselineId: project.activeBaselineId,
      snapshotId, createdAt, trigger, scope, files: Object.fromEntries(files),
      ...(parent === undefined ? {} : { parentSnapshotId: parent.snapshotId }),
      ...(provenance === undefined ? {} : { provenance }),
    }
    const path = snapshotPath(root, snapshotId)
    if (await fileStatus(path) !== undefined) throw projectError('CONFLICT', 'Snapshot ID is already in use', { snapshotId })
    signal.throwIfAborted()
    await writeFileAtomic(path, JSON.stringify(manifest) + '\n', privateWrite)
    try {
      await this.projects.save({ ...project, latestSnapshotId: snapshotId })
    } catch (error) {
      await rm(path)
      throw error
    }
    return manifest
  }

  /**
   * Creates a complete manifest, inheriting out-of-scope entries for a feature snapshot.
   * @param projectId - owning workspace.
   * @param trigger - reason for the snapshot.
   * @param scope - complete project or feature scope.
   * @param signal - caller cancellation.
   * @param provenance - optional workflow checkpoint metadata.
   * @returns the committed snapshot.
   */
  async createSnapshot(
    projectId: ProjectId, trigger: ProjectSnapshotManifest['trigger'],
    scope: SnapshotScope, signal: AbortSignal, provenance?: ProjectSnapshotManifest['provenance'],
  ): Promise<ProjectSnapshotManifest> {
    return this.projects.run(projectId, signal, control => this.snapshot(this.projects.get(projectId), trigger, scope, control, provenance))
  }

  /**
   * Lists newest snapshots first, optionally selecting history affecting a feature.
   * @param projectId - owning workspace.
   * @param featureDir - optional feature filter.
   * @param signal - caller cancellation.
   * @returns snapshots matching the selection.
   */
  async listSnapshots(
    projectId: ProjectId, featureDir: string | undefined, signal: AbortSignal,
  ): Promise<readonly ProjectSnapshotManifest[]> {
    return this.projects.run(projectId, signal, async (control) => {
      if (featureDir !== undefined) assertActivePath(featureDir)
      const items = await this.snapshots(this.projects.get(projectId), control)
      return featureDir === undefined ? items : items.filter(item =>
        item.scope.kind === 'project' || below(featureDir, item.scope.featureDir) || below(item.scope.featureDir, featureDir))
    })
  }

  /**
   * Compares manifest hashes and loads text only for a requested changed file.
   * @param request - snapshot identities and optional path filters.
   * @param signal - caller cancellation.
   * @returns path changes and optional unified text diff.
   */
  async diffSnapshots(request: ModelingRpcRequest<'modeling.projects.diffSnapshots'>, signal: AbortSignal): Promise<SnapshotDiffResult> {
    const { projectId, leftId, rightId, relPath, relPathPrefix } = request
    return this.projects.run(projectId, signal, async (control) => {
      const project = this.projects.get(projectId)
      const [left, right] = await Promise.all([this.readSnapshot(project, leftId, control), this.readSnapshot(project, rightId, control)])
      const changes = diffPaths(left.files, right.files).filter(change =>
        (relPath === undefined || change.path === relPath) && (relPathPrefix === undefined || below(relPathPrefix, change.path)))
      const result = {
        added: changes.filter(change => change.before === undefined).map(change => change.path),
        removed: changes.filter(change => change.after === undefined).map(change => change.path),
        modified: changes.filter(change => change.before !== undefined && change.after !== undefined).map(change => change.path),
      }
      const change = changes[0]
      if (relPath === undefined || change === undefined) return result
      const text = async (entry: Entry | undefined) => entry === undefined ? '' : textContent(
        await readVerified(objectPath(project.workspaceRoot, entry.sha256), entry, control),
      )
      const [oldText, newText] = await Promise.all([text(change.before), text(change.after)])
      const unified = oldText === undefined || newText === undefined ? null
        : createTwoFilesPatch(change.before === undefined ? '/dev/null' : 'a/' + relPath,
          change.after === undefined ? '/dev/null' : 'b/' + relPath, oldText, newText, '', '', { timeout: 1000 }) ?? null
      return { ...result, document: { path: relPath, unified } }
    })
  }

  private protectedChanges(project: ModelingProjectRecord, changes: readonly Change[], allowOwnBaseline: boolean): readonly string[] {
    const protections = this.projects.protections().filter(item => !allowOwnBaseline || item.projectId !== project.projectId)
    return changes.filter(({ path }) => {
      const target = join(project.workspaceRoot, path)
      return protections.some(item => item.readonlyPaths.some(entry =>
        containsPath(entry, target) || containsPath(target, entry)))
    }).map(change => change.path)
  }

  private async preflight(root: string, changes: readonly Change[], signal: AbortSignal): Promise<void> {
    for (const change of changes) {
      signal.throwIfAborted()
      assertActivePath(change.path)
      const target = managedPath(root, change.path)
      const state = await fileStatus(target)
      if (state !== undefined && !state.isFile()) throw projectError('CONFLICT', 'Rollback target is not a regular file', { path: change.path })
      const current = state === undefined ? undefined : await hashFile(target, signal)
      if (current?.sha256 !== change.before?.sha256) throw projectError('CONFLICT', 'Working file changed during version operation', { path: change.path })
      if (change.after !== undefined) {
        const object = await fileStatus(objectPath(root, change.after.sha256))
        if (!object?.isFile() || object.size !== change.after.size) throw projectError('CONFLICT', 'Snapshot object is missing or invalid', { path: change.path })
      }
    }
  }

  private async writeChange(root: string, path: string, entry: Entry | undefined, signal: AbortSignal): Promise<void> {
    const target = managedPath(root, path)
    if (entry === undefined) {
      signal.throwIfAborted()
      await rm(target, { force: true })
    } else {
      const bytes = await readVerified(objectPath(root, entry.sha256), entry, signal)
      await writeFileAtomic(target, bytes, { ...privateWrite, mode: 0o644 })
    }
  }

  private async applyChanges<T>(
    root: string, changes: readonly Change[], signal: AbortSignal, commit: () => Promise<T>,
  ): Promise<T> {
    await this.preflight(root, changes, signal)
    const applied: Change[] = []
    try {
      for (const change of changes) {
        signal.throwIfAborted()
        await this.writeChange(root, change.path, change.after, signal)
        applied.push(change)
      }
      signal.throwIfAborted()
      return await commit()
    } catch (error) {
      const recovery = new AbortController().signal
      const failed = []
      for (const change of applied.reverse()) {
        try {
          await this.writeChange(root, change.path, change.before, recovery)
        } catch (_recoveryError) {
          failed.push(change.path)
        }
      }
      if (failed.length > 0) throw projectError('CONFLICT', 'Version operation failed and some files could not be recovered', { paths: failed })
      throw error
    }
  }

  /**
   * Saves a protective snapshot, then restores only differing mutable files in scope.
   * @param request - target snapshot, scope and optional initiating Session.
   * @param signal - caller cancellation.
   * @returns the post-rollback snapshot representing the restored state.
   */
  async rollbackSnapshot(request: ModelingRpcRequest<'modeling.projects.rollbackSnapshot'>, signal: AbortSignal): Promise<ProjectSnapshotManifest> {
    const { projectId, snapshotId, scope, sessionId = 'host' } = request
    return this.projects.run(projectId, signal, async (control) => {
      const original = this.projects.get(projectId)
      const target = await this.readSnapshot(original, snapshotId, control)
      const before = await this.snapshot(original, 'manual-rollback', scope, control)
      const project = this.projects.get(projectId)
      const affected = diffPaths(before.files, target.files).filter(change => inScope(scope, change.path))
      const audit = {
        projectId, sessionId, actor: 'owner', category: 'rollback' as const, targetResource: snapshotId,
        scopeSummary: scope.kind === 'project' ? 'project' : scope.featureDir,
        details: { protectionSnapshotId: before.snapshotId, targetSnapshotId: snapshotId, paths: affected.map(change => change.path) },
      }
      const protectedPaths = this.protectedChanges(project, affected, false)
      if (protectedPaths.length > 0) {
        await this.projects.appendAudit({ ...audit, decision: 'blocked' })
        throw projectError('ORIGINAL_BASELINE_IMMUTABLE', 'Rollback would modify original requirement files', { paths: protectedPaths })
      }
      try {
        return await this.applyChanges(project.workspaceRoot, affected, control, async () => {
          const restored = await this.snapshot(project, 'manual-rollback', scope, control)
          try {
            await this.projects.appendAudit({ ...audit, decision: 'completed', details: { ...audit.details, restoredSnapshotId: restored.snapshotId } })
          } catch (error) {
            await this.projects.save(project)
            await rm(snapshotPath(project.workspaceRoot, restored.snapshotId))
            throw error
          }
          return restored
        })
      } catch (error) {
        await this.projects.appendAudit({ ...audit, decision: 'failed' })
        throw error
      }
    })
  }

  /**
   * Saves a raw source into an unsealed baseline without writing to the active tree.
   * @param query - validated project, baseline and filename metadata.
   * @param body - backpressured byte stream.
   * @param signal - caller cancellation.
   * @returns the registered draft baseline.
   */
  async uploadBaseline(query: BaselineUploadQuery, body: ReadableStream<Uint8Array>, signal: AbortSignal): Promise<ProjectBaseline> {
    const { projectId, baselineId, filename } = query
    return this.projects.run(projectId, signal, async (control) => {
      const project = this.projects.get(projectId)
      const root = project.workspaceRoot
      const existing = project.baselines.find(item => item.baselineId === baselineId)
      if (existing?.lockedAt !== undefined) throw projectError('CONFLICT', 'Baseline is already locked', { baselineId })
      const target = managedPath(root, baselinePath(baselineId) + '/source/' + filename)
      const temporary = managedPath(root, '.modeling/staging/' + baselineId + '/.upload-' + randomBytes(10).toString('hex'))
      await mkdir(dirname(temporary), { recursive: true, mode: 0o700 })
      try {
        await pipeline(Readable.fromWeb(body), createWriteStream(temporary, { flags: 'wx', mode: 0o600 }), { signal: control })
        const uploaded = await hashFile(temporary, control)
        if (uploaded.size === 0) throw projectError('INVALID_INPUT', 'Uploaded document is empty')
        const present = await fileStatus(target)
        if (present !== undefined) {
          const previous = await hashFile(target, control)
          if (uploaded.sha256 !== previous.sha256) throw projectError('CONFLICT', 'A different source already exists at that name', { filename })
          if (existing !== undefined) return existing
        }
        let current = project
        if (existing === undefined && project.activeBaselineId !== null) {
          await readArchive(root, project.activeBaselineId, control)
          await this.snapshot(project, 'baseline-locked', projectScope, control)
          current = this.projects.get(projectId)
        }
        if (present === undefined) {
          control.throwIfAborted()
          await mkdir(dirname(target), { recursive: true, mode: 0o700 })
          await rename(temporary, target)
        }
        const record: ProjectBaseline = existing ?? { recordSchemaVersion: 1, baselineId, createdAt: new Date().toISOString(), paths: [] }
        if (existing === undefined) await this.projects.save({ ...current, baselines: [...current.baselines, record] })
        return record
      } finally {
        await rm(temporary, { force: true })
      }
    })
  }

  /**
   * Seals active originals or a prepared staging tree in a separate immutable archive.
   * @param projectId - owning workspace.
   * @param baselineId - explicit requirement version.
   * @param paths - paths of original documents and locked Markdown in their active layout.
   * @param signal - caller cancellation.
   * @param sourcePaths - explicit original extracts, including MinerU Markdown.
   * @returns workspace state after registration.
   */
  async archiveBaseline(
    projectId: ProjectId, baselineId: BaselineId, paths: readonly string[], signal: AbortSignal, sourcePaths: readonly string[] = [],
  ): Promise<ModelingProjectRecord> {
    return this.projects.run(projectId, signal, async (control) => {
      const project = this.projects.get(projectId)
      const root = project.workspaceRoot
      const existing = project.baselines.find(baseline => baseline.baselineId === baselineId)
      const readonlyPaths = [...new Set(paths)].sort()
      const sourceInputs = new Set([...sourcePaths, ...readonlyPaths.filter(path => /\.(?:docx|pdf)$/i.test(path))])
      if (sourcePaths.some(path => !readonlyPaths.includes(path) || !/\.(?:docx|pdf|md)$/i.test(path))) {
        throw projectError('INVALID_INPUT', 'Baseline sources must be registered requirement documents or Markdown')
      }
      const prepared = project.activeBaselineId !== null || existing !== undefined
      const sourcePrefix = baselinePath(baselineId) + '/source/'
      const stagingPrefix = '.modeling/staging/' + baselineId + '/'
      const manifestPath = managedPath(root, baselinePath(baselineId) + '/archive.json')
      if (existing?.lockedAt !== undefined) {
        if (JSON.stringify([...existing.paths].sort()) !== JSON.stringify(readonlyPaths)) {
          throw projectError('CONFLICT', 'A locked baseline cannot be edited', { baselineId })
        }
        return project
      }
      const inputs = new Map<string, Entry>()
      const sourceFiles = new Map<string, Entry>()
      for (const source of await readDirectory(managedPath(root, baselinePath(baselineId) + '/source'))) {
        if (source.isFile()) sourceFiles.set(source.name, await capture(root, managedPath(root, sourcePrefix + source.name), control))
      }
      const chunks = managedPath(root, (prepared ? stagingPrefix : '') + 'chunks.json')
      const hasChunks = (await fileStatus(chunks))?.isFile() === true
      if (prepared && !hasChunks) throw projectError('CONFLICT', 'Baseline requires an itemized staging index', { baselineId })

      for (const path of new Set([...readonlyPaths, ...(hasChunks ? ['chunks.json'] : [])])) {
        assertActivePath(path)
        if (!/^(?:chunks\.json)$|\.(?:md|docx|pdf)$/i.test(path)) {
          throw projectError('INVALID_INPUT', 'Baseline entries must be requirement documents, Markdown or chunks.json', { path })
        }
        const candidate = managedPath(root, (prepared ? stagingPrefix : '') + path)
        const upload = prepared ? sourceFiles.get(basename(path)) : undefined
        const candidateStatus = await fileStatus(candidate)
        if (candidateStatus?.isFile() === true) inputs.set(path, await capture(root, candidate, control))
        else if (upload !== undefined) inputs.set(path, upload)
        else throw projectError('NOT_FOUND', 'Original input is missing', { path })
      }

      for (const [path, entry] of inputs) {
        const archivedRelative = sourceInputs.has(path) ? 'source/' + path : path
        const archived = managedPath(root, baselinePath(baselineId) + '/' + archivedRelative)
        const previous = await fileStatus(archived)
        if (previous !== undefined) {
          const current = await hashFile(archived, control)
          if (current.sha256 !== entry.sha256) throw projectError('CONFLICT', 'Archived input already has different content', { path })
          continue
        }
        await writeFileAtomic(archived, await readVerified(objectPath(root, entry.sha256), entry, control), privateWrite)
      }
      const manifest: BaselineArchiveManifest = {
        recordSchemaVersion: 1, baselineId, files: Object.fromEntries(inputs), sourceFiles: Object.fromEntries(sourceFiles),
      }
      control.throwIfAborted()
      await writeFileAtomic(manifestPath, JSON.stringify(manifest) + '\n', privateWrite)
      const time = new Date().toISOString()
      const baseline: ProjectBaseline = {
        recordSchemaVersion: 1, baselineId, paths: readonlyPaths, createdAt: existing?.createdAt ?? time, lockedAt: time,
      }
      const activate = !prepared
      const next: ModelingProjectRecord = {
        ...project, baselines: [...project.baselines.filter(item => item.baselineId !== baselineId), baseline],
        ...(activate ? { activeBaselineId: baselineId, readonlyBaselinePaths: readonlyPaths } : {}),
      }
      await this.projects.save(next)
      return next
    })
  }

  /**
   * Switches to a sealed and explicitly selected baseline, leaving model outputs in place.
   * @param request - target baseline and initiating Session.
   * @param signal - caller cancellation.
   * @returns the committed project record.
   */
  async switchBaseline(request: ModelingRpcRequest<'modeling.projects.switchBaseline'>, signal: AbortSignal): Promise<ModelingProjectRecord> {
    const { projectId, baselineId, sessionId = 'host' } = request
    return this.projects.run(projectId, signal, async (control) => {
      const original = this.projects.get(projectId)
      if (original.activeBaselineId === baselineId) return original
      const baseline = original.baselines.find(item => item.baselineId === baselineId)
      if (baseline?.lockedAt === undefined) throw projectError('CONFLICT', 'Only a sealed baseline can be activated', { baselineId })
      const next = await readArchive(original.workspaceRoot, baselineId, control)
      const previous = original.activeBaselineId === null ? undefined
        : await readArchive(original.workspaceRoot, original.activeBaselineId, control)
      const before = await this.snapshot(original, 'baseline-locked', projectScope, control)
      const project = this.projects.get(projectId)
      const paths = new Set([...Object.keys(previous?.files ?? {}), ...Object.keys(next.files)])
      const active = Object.fromEntries(Object.entries(before.files).filter(([path]) => paths.has(path)))
      const changes = diffPaths(active, next.files)
      const audit = {
        projectId, sessionId, actor: 'owner', category: 'baseline-switch' as const, targetResource: baselineId,
        scopeSummary: 'project', details: { protectionSnapshotId: before.snapshotId, paths: changes.map(change => change.path) },
      }
      const protectedPaths = this.protectedChanges(project, changes, true)
      if (protectedPaths.length > 0) {
        await this.projects.appendAudit({ ...audit, decision: 'blocked' })
        throw projectError('ORIGINAL_BASELINE_IMMUTABLE', 'Baseline switch would modify another project’s originals', {
          paths: protectedPaths,
        })
      }
      try {
        return await this.applyChanges(project.workspaceRoot, changes, control, async () => {
          await this.snapshot({ ...project, activeBaselineId: baselineId, readonlyBaselinePaths: baseline.paths }, 'baseline-locked', projectScope, control)
          try {
            await this.projects.appendAudit({ ...audit, decision: 'completed' })
          } catch (error) {
            const committed = this.projects.get(projectId)
            await this.projects.save(project)
            if (committed.latestSnapshotId !== undefined) await rm(snapshotPath(project.workspaceRoot, committed.latestSnapshotId))
            throw error
          }
          return this.projects.get(projectId)
        })
      } catch (error) {
        await this.projects.appendAudit({ ...audit, decision: 'failed' })
        throw error
      }
    })
  }

  /**
   * Computes drift from the latest snapshot, destination and current regular TTL outputs.
   * @param projectId - owning workspace.
   * @param signal - caller cancellation.
   * @returns local synchronization status.
   */
  async graphdbSyncStatus(projectId: ProjectId, signal: AbortSignal): Promise<GraphdbSyncStatus> {
    return this.projects.run(projectId, signal, async (control) => {
      const project = this.projects.get(projectId)
      const fingerprintPath = project.graphdbSyncRecord?.ttlPath
      if (fingerprintPath !== undefined) {
        assertActivePath(fingerprintPath)
        const path = managedPath(project.workspaceRoot, fingerprintPath)
        const present = await fileStatus(path)
        const hash = present?.isFile() === true ? (await hashFile(path, control)).sha256 : undefined
        return this.projects.getGraphdbSyncStatus(project, hash)
      }
      const hashes: { readonly path: string; readonly sha256: string }[] = []
      if (project.graphdbSyncRecord !== undefined) {
        const output = await fileStatus(managedPath(project.workspaceRoot, 'output'))
        if (output?.isDirectory() === true) {
          for await (const path of activeFiles(project.workspaceRoot, 'output', control)) {
            if (extname(path).toLowerCase() === '.ttl' && this.projects.partitionOf(projectId, path) === 'ontology-artifacts') {
              const { sha256 } = await hashFile(managedPath(project.workspaceRoot, path), control)
              hashes.push({ path, sha256 })
            }
          }
        }
      }
      const hash = hashes.length < 2 ? hashes[0]?.sha256
        : createHash('sha256').update(JSON.stringify(hashes)).digest('hex')
      return this.projects.getGraphdbSyncStatus(project, hash)
    })
  }

  /**
   * Removes expired workflow manifests and their unreferenced objects.
   * Baselines, audit-linked history, manual snapshots and the latest state are retained.
   * @param projectId - owning workspace.
   * @param signal - caller cancellation.
   * @returns number of removed object files.
   */
  async gcOrphanObjects(projectId: ProjectId, signal: AbortSignal): Promise<number> {
    return this.projects.run(projectId, signal, async (control) => {
      const project = this.projects.get(projectId)
      const root = project.workspaceRoot
      const references = new Set<string>()
      const add = (files: ProjectFileIndex) => {
        for (const entry of Object.values(files)) references.add(entry.sha256)
      }
      for (const baseline of project.baselines) {
        control.throwIfAborted()
        if (baseline.lockedAt === undefined) continue
        const archive = await readArchive(root, baseline.baselineId, control)
        add(archive.files)
        add(archive.sourceFiles)
      }
      const items = await this.snapshots(project, control)
      const keepRuns = new Set(items.flatMap(item => item.provenance === undefined ? [] : [item.provenance.runId]))
      const recentRuns = new Set([...keepRuns].slice(0, this.retainRecentRuns))
      const auditTargets = new Set(this.projects.listAuditRecords(projectId).map(record => record.targetResource))
      for (const item of items) {
        control.throwIfAborted()
        if (item.provenance === undefined || recentRuns.has(item.provenance.runId)
          || item.trigger === 'baseline-locked' || item.snapshotId === project.latestSnapshotId
          || item.snapshotId === project.graphdbSyncRecord?.snapshotId || auditTargets.has(item.snapshotId)) add(item.files)
        else await rm(snapshotPath(root, item.snapshotId))
      }
      let removed = 0
      for (const shard of await readDirectory(managedPath(root, objectsDir))) {
        if (!shard.isDirectory() || !/^[a-f0-9]{2}$/.test(shard.name)) continue
        const path = managedPath(root, objectsDir + '/' + shard.name)
        for (const entry of await readDirectory(path)) {
          control.throwIfAborted()
          if (!entry.isFile() || !entry.name.startsWith(shard.name) || !sha256Schema.safeParse(entry.name).success) continue
          if (references.has(entry.name)) continue
          await rm(objectPath(root, entry.name))
          removed++
        }
      }
      return removed
    })
  }
}
