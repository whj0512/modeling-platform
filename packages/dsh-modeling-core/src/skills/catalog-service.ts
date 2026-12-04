/** Reconciles versionless Skill metadata, protects mutations and publishes catalog snapshots. */
import { randomBytes } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { SkillRegistry, SkillSummary } from '@deepseek-ai/dsh-skill'
import type { KvTable } from '@deepseek-ai/dsh-storage-domain'
import { UNFILED_SKILL_FOLDER_ID, isValidKebabSkillName } from '@modeling/dsh-modeling-protocol'
import type {
  ModelingRpcRequest, SkillDeleteTarget, SkillDetail, SkillFolderRecord, SkillGraphEdge, SkillImportPreview,
  SkillMetaRecord, SkillName, SkillRelationGraph, SkillTreeEntry, SkillTreeSnapshot, WorkflowRecord,
} from '@modeling/dsh-modeling-protocol'

import { projectError } from '../projects/path-safety.ts'
import { builtinSkillContracts, defaultSkillFolders, emptySkillContract } from './builtin-contracts.ts'
import { isManagedSummary, listPackageFiles, managedSkillPath, readPackageFile, statEntry } from './package-reader.ts'
import { prepareSkillZip, replaceSkillPackage } from './zip-importer.ts'
import type { StagedSkillImport } from './zip-importer.ts'

type CatalogTable<K extends string, V> = Pick<KvTable<K, V>, 'get' | 'put' | 'delete' | 'entries'>
type References = (names: ReadonlySet<SkillName>) => readonly WorkflowRecord[]
type Listener = (snapshot: SkillTreeSnapshot) => void
type Request<Name extends (
  'createFolder' | 'renameFolder' | 'moveSkill' | 'setCustomRelations' | 'commitImport'
)> = ModelingRpcRequest<`modeling.skills.${Name}`>

interface PendingImport {
  readonly staged: StagedSkillImport
  readonly folderId: string | undefined
  readonly timer: NodeJS.Timeout
}

const MAX_PENDING_IMPORTS = 8

/** Owns the Skill metadata tables and coalesces mutations into consistent tree snapshots. */
export class ModelingSkillCatalogService {
  private readonly listeners = new Set<Listener>()
  private readonly imports = new Map<string, PendingImport>()
  private readonly uploads = new Set<Promise<SkillImportPreview>>()
  private readonly lifetime = new AbortController()
  private native = new Map<SkillName, SkillSummary>()
  private readonly installed = new Set<SkillName>()
  private tail = Promise.resolve()

  /**
   * Binds the catalog to the native registry and the single storage owner.
   * @param folders - durable logical folder table.
   * @param metadata - durable per-name metadata.
   * @param skills - native discovery service.
   * @param root - platform Skill directory.
   * @param reportError - background error reporter.
   * @param findReferences - Phase 4 workflow reference lookup, empty until supplied.
   */
  constructor(
    private readonly folders: CatalogTable<string, SkillFolderRecord>,
    private readonly metadata: CatalogTable<SkillName, SkillMetaRecord>,
    private readonly skills: Pick<SkillRegistry, 'list'>,
    private readonly root: string,
    private readonly reportError: (error: unknown) => void,
    private readonly findReferences: References = () => [],
  ) {}

  private async run<T>(signal: AbortSignal, operation: (active: AbortSignal) => Promise<T>): Promise<T> {
    const active = AbortSignal.any([signal, this.lifetime.signal])
    const result = this.tail.then(() => {
      active.throwIfAborted()
      return operation(active)
    })
    this.tail = result.then(() => {}, () => {})
    return result
  }

  /** Aborts service work, drains mutations and removes uncommitted uploads. */
  async close(): Promise<void> {
    this.lifetime.abort()
    this.listeners.clear()
    await Promise.allSettled(this.uploads)
    await this.tail
    await Promise.all([...this.imports.keys()].map(id => this.discard(id)))
  }

  /**
   * Seeds default folders and reconciles native catalog winners with persisted records.
   * @param signal - cancellation of the reconciliation.
   */
  async reconcileWithNativeCatalog(signal: AbortSignal): Promise<void> {
    await this.run(signal, async (active) => {
      if (this.folders.get(UNFILED_SKILL_FOLDER_ID) === undefined) {
        // The reserved folder is seeded last, so interrupted initialization can resume.
        for (const folder of defaultSkillFolders) {
          active.throwIfAborted()
          if (this.folders.get(folder.folderId) === undefined) await this.folders.put(folder.folderId, folder)
        }
      }
      const observed = await this.skills.list({ signal: active })
      const native = new Map<SkillName, SkillSummary>()
      for (const summary of observed) {
        active.throwIfAborted()
        if (!isValidKebabSkillName(summary.name)) continue
        const name = summary.name
        if (summary.source === 'user-dsh' && summary.path !== undefined && (await statEntry(summary.path)) === undefined) continue
        native.set(name, summary)
        if (this.metadata.get(name) === undefined) await this.metadata.put(name, this.newMeta(name))
      }
      for (const name of this.installed) {
        if (native.has(name) || (await statEntry(join(this.root, name, 'SKILL.md'))) === undefined) this.installed.delete(name)
      }
      this.native = native
      this.publish()
    })
  }

  /**
   * Returns a snapshot of the current logical tree.
   * @returns folders and Skill entries, including uninstalled metadata.
   */
  getTreeSnapshot(): SkillTreeSnapshot {
    return {
      folders: Array.from(this.folders.entries(), ([, folder]) => folder).sort((a, b) => a.order - b.order),
      skillMeta: Array.from(this.metadata.entries(), ([, record]) => this.entry(record))
        .sort((a, b) => a.displayName.localeCompare(b.displayName)),
    }
  }

  /**
   * Sends an initial snapshot then forwards changes until the stream closes.
   * @param listener - snapshot sink.
   * @param signal - stream cancellation.
   * @returns a promise settled when the subscription ends.
   */
  async subscribe(listener: Listener, signal: AbortSignal): Promise<void> {
    const active = AbortSignal.any([signal, this.lifetime.signal])
    if (active.aborted) return
    this.listeners.add(listener)
    try {
      listener(this.getTreeSnapshot())
      await new Promise<void>((resolve) => {
        if (active.aborted) resolve()
        else active.addEventListener('abort', () => { resolve() }, { once: true })
      })
    } finally {
      this.listeners.delete(listener)
    }
  }

  /**
   * Creates a logical directory without changing the native Skill filesystem.
   * @param request - parent, name and optional description.
   * @param signal - request cancellation.
   * @returns the new logical folder.
   */
  async createFolder(request: Request<'createFolder'>, signal: AbortSignal): Promise<SkillFolderRecord> {
    return this.run(signal, async () => {
      if (request.parentId !== null) this.getFolder(request.parentId)
      const siblings = this.checkFolderName(request.parentId, request.name)
      const order = Math.max(0, ...siblings.map(folder => folder.order + 1))
      const record = {
        recordSchemaVersion: 1, folderId: randomBytes(16).toString('hex'), parentId: request.parentId,
        name: request.name, order, ...(request.description !== undefined && { description: request.description }),
      } as const
      await this.folders.put(record.folderId, record)
      this.publish()
      return record
    })
  }

  /**
   * Updates a logical folder label.
   * @param request - folder and new label.
   * @param signal - request cancellation.
   * @returns the renamed folder.
   */
  async renameFolder(request: Request<'renameFolder'>, signal: AbortSignal): Promise<SkillFolderRecord> {
    return this.run(signal, async () => {
      const record = this.getFolder(request.folderId)
      this.checkFolderName(record.parentId, request.name, record.folderId)
      const updated = { ...record, name: request.name }
      await this.folders.put(record.folderId, updated)
      this.publish()
      return updated
    })
  }

  /**
   * Removes an empty logical folder, preserving the unclassified destination.
   * @param folderId - logical folder id.
   * @param signal - request cancellation.
   * @returns the RPC completion sentinel.
   */
  async deleteFolder(folderId: string, signal: AbortSignal): Promise<null> {
    return this.run(signal, async () => {
      this.getFolder(folderId)
      if (folderId === UNFILED_SKILL_FOLDER_ID) throw projectError('CONFLICT', 'The unclassified folder is reserved')
      if (Array.from(this.folders.entries()).some(([, folder]) => folder.parentId === folderId)
        || Array.from(this.metadata.entries()).some(([, record]) => record.folderId === folderId)) {
        throw projectError('CONFLICT', 'Only an empty folder can be removed')
      }
      await this.folders.delete(folderId)
      this.publish()
      return null
    })
  }

  /**
   * Files a Skill in a logical directory without moving its native package.
   * @param request - skill and destination folder.
   * @param signal - request cancellation.
   * @returns the updated metadata.
   */
  async moveSkill(request: Request<'moveSkill'>, signal: AbortSignal): Promise<SkillMetaRecord> {
    return this.run(signal, async () => {
      this.getFolder(request.folderId)
      return this.updateMeta(request.skillName, { folderId: request.folderId })
    })
  }

  /**
   * Replaces user-declared relationship labels for a Skill.
   * @param request - source Skill and relationship targets.
   * @param signal - request cancellation.
   * @returns the updated Skill metadata.
   */
  async setCustomRelations(request: Request<'setCustomRelations'>, signal: AbortSignal): Promise<SkillMetaRecord> {
    return this.run(signal, async () => {
      const targets = new Set<SkillName>()
      for (const relation of request.customRelations) {
        this.getMeta(relation.skillName)
        if (relation.skillName === request.skillName || targets.has(relation.skillName)) {
          throw projectError('INVALID_INPUT', 'Custom relation targets must be distinct and cannot refer to the same Skill')
        }
        targets.add(relation.skillName)
      }
      return this.updateMeta(request.skillName, { customRelations: request.customRelations })
    })
  }

  /**
   * Gets read-only metadata and package contents available for preview.
   * @param name - native Skill identity.
   * @param signal - request cancellation.
   * @returns details with a portable file index and current references.
   */
  async getDetail(name: SkillName, signal: AbortSignal): Promise<SkillDetail> {
    return this.run(signal, async (active) => {
      const record = this.getMeta(name)
      const summary = this.native.get(name)
      return {
        ...this.entry(record), description: summary?.description ?? null, invocation: summary?.invocation ?? null,
        files: await listPackageFiles(this.root, summary, active), workflows: this.inspectDeleteImpact({ skillName: name }),
      }
    })
  }

  /**
   * Reads one bounded UTF-8 file from the selected native Skill.
   * @param name - native Skill identity.
   * @param path - portable package-relative path.
   * @param signal - request cancellation.
   * @returns plaintext contents for the browser.
   */
  async readPackageFile(name: SkillName, path: string, signal: AbortSignal): Promise<string> {
    return this.run(signal, (active) => {
      this.getMeta(name)
      return readPackageFile(this.root, this.native.get(name), path, active)
    })
  }

  /**
   * Computes typed contract, collaboration and reference relationships.
   * @param signal - request cancellation.
   * @returns all catalog nodes and their currently resolved edges.
   */
  getRelationGraph(signal: AbortSignal): SkillRelationGraph {
    const nodes = this.getTreeSnapshot().skillMeta
    const edges: SkillGraphEdge[] = []
    const registered = new Set(nodes.map(node => node.skillName))
    const active = nodes.filter(node => node.status === 'active' && node.physicalStatus === 'present')
    const consumers = new Map<string, SkillName[]>()
    for (const node of active) {
      for (const artifact of new Set(node.ioContract.inputs)) {
        const names = consumers.get(artifact) ?? []
        names.push(node.skillName)
        consumers.set(artifact, names)
      }
    }
    for (const from of active) {
      signal.throwIfAborted()
      const matches = new Map<SkillName, string[]>()
      for (const artifact of new Set(from.ioContract.outputs)) {
        for (const to of consumers.get(artifact) ?? []) {
          if (from.skillName === to) continue
          const artifacts = matches.get(to) ?? []
          artifacts.push(artifact)
          matches.set(to, artifacts)
        }
      }
      for (const [to, artifacts] of matches) edges.push({ kind: 'contract-flow', from: from.skillName, to, artifacts })
      const builtin = builtinSkillContracts.get(from.skillName)
      if (builtin === undefined) continue
      for (const to of active) {
        if (from.skillName < to.skillName && to.folderId === from.folderId
          && builtinSkillContracts.get(to.skillName)?.folderId === builtin.folderId) {
          edges.push({ kind: 'folder-sibling', from: from.skillName, to: to.skillName })
        }
      }
    }
    for (const node of nodes) {
      signal.throwIfAborted()
      for (const relation of node.customRelations) {
        if (registered.has(relation.skillName)) edges.push({
          kind: 'folder-sibling', from: node.skillName, to: relation.skillName, label: relation.label,
        })
      }
      for (const workflow of this.findReferences(new Set([node.skillName]))) {
        edges.push({ kind: 'workflow-ref', from: node.skillName, workflow })
      }
    }
    return { nodes, edges }
  }

  /**
   * Collects workflows that use a Skill or any Skill in a logical subtree.
   * @param target - skill or folder selection.
   * @returns durable workflow references known to this phase.
   */
  inspectDeleteImpact(target: SkillDeleteTarget): readonly WorkflowRecord[] {
    if ('skillName' in target) {
      this.getMeta(target.skillName)
      return this.findReferences(new Set([target.skillName]))
    }
    this.getFolder(target.folderId)
    const descendants = new Set([target.folderId])
    const children = new Map<string, string[]>()
    for (const [, folder] of this.folders.entries()) {
      if (folder.parentId === null) continue
      const ids = children.get(folder.parentId) ?? []
      ids.push(folder.folderId)
      children.set(folder.parentId, ids)
    }
    for (const id of descendants) for (const child of children.get(id) ?? []) descendants.add(child)
    const names = new Set<SkillName>()
    for (const [name, record] of this.metadata.entries()) {
      if (descendants.has(record.folderId)) names.add(name)
    }
    return this.findReferences(names)
  }

  /**
   * Archives or restores the Skill in management while keeping native invocation intact.
   * @param name - native Skill identity.
   * @param status - desired catalog visibility.
   * @param signal - request cancellation.
   * @returns the updated Skill metadata.
   */
  async setStatus(name: SkillName, status: SkillMetaRecord['status'], signal: AbortSignal): Promise<SkillMetaRecord> {
    return this.run(signal, () => this.updateMeta(name, { status }))
  }

  /**
   * Removes a managed native package after rechecking references inside the mutation lock.
   * @param name - native Skill identity.
   * @param signal - request cancellation.
   * @returns the RPC completion sentinel.
   */
  async deleteSkill(name: SkillName, signal: AbortSignal): Promise<null> {
    return this.run(signal, async (active) => {
      const references = this.inspectDeleteImpact({ skillName: name })
      if (references.length > 0) throw projectError('SKILL_IN_USE', 'Skill is referenced by workflows', {
        workflowIds: references.map(record => record.workflowId),
      })
      const summary = this.native.get(name)
      if (summary === undefined || !isManagedSummary(this.root, summary, name)) {
        throw projectError('CONFLICT', 'Only a managed user Skill package can be removed')
      }
      await replaceSkillPackage(managedSkillPath(this.root, name), null, active, async () => { await this.metadata.delete(name) })
      this.native.delete(name)
      this.installed.delete(name)
      this.publish()
      return null
    })
  }

  /**
   * Runs pre-check on a streamed ZIP and retains it for explicit confirmation.
   * @param body - streamed archive.
   * @param folderId - optional filing destination.
   * @param signal - upload cancellation.
   * @returns the normalized name, contract and overwrite requirement.
   */
  async prepareImport(body: ReadableStream<Uint8Array>, folderId: string | undefined, signal: AbortSignal): Promise<SkillImportPreview> {
    const active = AbortSignal.any([signal, this.lifetime.signal, AbortSignal.timeout(60_000)])
    active.throwIfAborted()
    if (folderId !== undefined) this.getFolder(folderId)
    if (this.imports.size + this.uploads.size >= MAX_PENDING_IMPORTS) throw projectError('CONFLICT', 'Too many pending Skill imports')
    const upload = this.stageImport(body, folderId, active)
    this.uploads.add(upload)
    try {
      return await upload
    } finally {
      this.uploads.delete(upload)
    }
  }

  /**
   * Installs the pre-checked archive after an explicit confirm or overwrite.
   * @param request - preview id and overwrite consent.
   * @param signal - request cancellation.
   * @returns the committed Skill metadata.
   */
  async commitImport(request: Request<'commitImport'>, signal: AbortSignal): Promise<SkillMetaRecord> {
    return this.run(signal, async (active) => {
      const pending = this.imports.get(request.importId)
      if (pending === undefined || Date.parse(pending.staged.preview.expiresAt) <= Date.now()) {
        throw projectError('NOT_FOUND', 'Skill import preview expired or is unavailable')
      }
      const { staged, folderId } = pending
      const { preview } = staged
      if (preview.existsOnDisk && !request.overwrite) throw projectError('CONFLICT', 'Confirm replacement of the existing Skill')
      if (folderId !== undefined) this.getFolder(folderId)
      const name = preview.kebabName
      const old = this.metadata.get(name) ?? this.newMeta(name)
      const record = {
        ...old, ioContract: preview.ioContract, importedAt: new Date().toISOString(),
        ...(preview.legacyId !== undefined && { legacyId: preview.legacyId }),
        ...(folderId !== undefined && { folderId }),
      }
      try {
        await replaceSkillPackage(managedSkillPath(this.root, name), staged, active, () => this.metadata.put(name, record))
      } finally {
        await this.discard(request.importId)
      }
      this.installed.add(name)
      this.publish()
      return record
    })
  }

  /**
   * Cancels an uncommitted import and clears its temporary files.
   * @param id - pending preview id.
   * @param signal - request cancellation.
   * @returns the RPC completion sentinel.
   */
  async cancelImport(id: string, signal: AbortSignal): Promise<null> {
    return this.run(signal, async () => {
      await this.discard(id)
      return null
    })
  }

  private async stageImport(body: ReadableStream<Uint8Array>, folderId: string | undefined, signal: AbortSignal) {
    const staged = await prepareSkillZip(this.root, body, signal)
    const { preview } = staged
    const timer = setTimeout(() => {
      void this.run(this.lifetime.signal, () => this.discard(preview.importId)).catch(this.reportError)
    }, Math.max(0, Date.parse(preview.expiresAt) - Date.now()))
    timer.unref()
    this.imports.set(preview.importId, { staged, timer, folderId })
    return preview
  }

  private async discard(id: string): Promise<void> {
    const pending = this.imports.get(id)
    if (pending === undefined) return
    clearTimeout(pending.timer)
    await rm(pending.staged.scratch, { recursive: true, force: true, maxRetries: 4 })
    this.imports.delete(id)
  }

  private getMeta(name: SkillName): SkillMetaRecord {
    const record = this.metadata.get(name)
    if (record === undefined) throw projectError('NOT_FOUND', 'Skill metadata does not exist')
    return record
  }

  private getFolder(id: string): SkillFolderRecord {
    const record = this.folders.get(id)
    if (record === undefined) throw projectError('NOT_FOUND', 'Skill folder does not exist')
    return record
  }

  private checkFolderName(parentId: string | null, name: string, exclude?: string): SkillFolderRecord[] {
    const siblings = Array.from(this.folders.entries(), ([, record]) => record).filter(folder => folder.parentId === parentId)
    if (siblings.some(folder => folder.folderId !== exclude && folder.name.toLowerCase() === name.toLowerCase())) {
      throw projectError('CONFLICT', 'A sibling folder already has this name')
    }
    return siblings
  }

  private newMeta(name: SkillName): SkillMetaRecord {
    const builtin = builtinSkillContracts.get(name)
    return {
      recordSchemaVersion: 1, skillName: name, displayName: name,
      folderId: builtin !== undefined && this.folders.get(builtin.folderId) !== undefined ? builtin.folderId : UNFILED_SKILL_FOLDER_ID,
      ...(builtin !== undefined && { legacyId: builtin.legacyId }),
      ioContract: builtin?.ioContract ?? emptySkillContract,
      securityLevel: builtin?.securityLevel ?? 'workspace-write', status: 'active', customRelations: [],
      importedAt: new Date().toISOString(),
    }
  }

  private entry(record: SkillMetaRecord): SkillTreeEntry {
    const summary = this.native.get(record.skillName)
    return {
      ...record, source: summary?.source ?? null,
      physicalStatus: summary !== undefined || this.installed.has(record.skillName) ? 'present' : 'missing',
      canDelete: summary !== undefined && isManagedSummary(this.root, summary, record.skillName),
    }
  }

  private async updateMeta(name: SkillName, change: Partial<SkillMetaRecord>): Promise<SkillMetaRecord> {
    const record = { ...this.getMeta(name), ...change }
    await this.metadata.put(name, record)
    this.publish()
    return record
  }

  private publish(): void {
    if (this.listeners.size === 0) return
    const snapshot = this.getTreeSnapshot()
    for (const listener of this.listeners) {
      try {
        listener(snapshot)
      } catch (error) {
        this.reportError(error)
      }
    }
  }
}
