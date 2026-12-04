/** Monotonic, synchronous Tool guard for registered original inputs and platform files. */
import { AsyncLocalStorage } from 'node:async_hooks'
import { isAbsolute, join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { ToolGuard } from '@deepseek-ai/dsh-tools'
// Adds the synchronous session working-directory accessor to Cordis.
import type {} from '@deepseek-ai/dsh-working-directory'
import { MODELING_ERROR_CODES } from '@modeling/dsh-modeling-protocol'
import type { ProjectId } from '@modeling/dsh-modeling-protocol'

import { containsPath, toolLexicalPath, toolPaths } from './path-safety.ts'
import type { ModelingProjectService } from './project-service.ts'

const pathKeys = new Set(['file_path', 'path', 'target_path', 'destination', 'source', 'source_path', 'old_path', 'new_path'])
const namedWriters = new Set(['str_replace_editor', 'delete_file', 'move_file', 'apply_patch'])
const code = MODELING_ERROR_CODES.ORIGINAL_BASELINE_IMMUTABLE
const metadataDenial = '[' + code + '] .modeling/ is managed by the platform version store.'
const baselineDenial = '[' + code + '] Original requirements and locked entries are read-only.'
const unresolvedDenial = '[' + code + '] The tool write target could not be resolved safely.'

function writeTargets(args: unknown): string[] {
  if (typeof args !== 'object' || args === null) return []
  if (Array.isArray(args)) return args.flatMap(writeTargets)
  return Object.entries(args).flatMap(([key, value]: [string, unknown]) =>
    pathKeys.has(key) && typeof value === 'string' ? [value] : writeTargets(value))
}

interface Lease {
  readonly projectId: ProjectId
  active: boolean
}

/** Provides the Tool guard and a Host-owned, project-scoped itemization lease. */
export class ModelingWorkspaceGuard {
  private readonly leases = new AsyncLocalStorage<Lease>()

  /**
   * Sets the source of durable protections and the session path resolver.
   * @param projects - in-memory snapshot of persisted project records.
   * @param workingDirectory - synchronous resolver matching the native write tools.
   */
  constructor(
    private readonly projects: Pick<ModelingProjectService, 'protections'>,
    private readonly workingDirectory: Pick<Context['workingDirectory'], 'defaultDirectory' | 'get'>,
  ) {}

  /**
   * Allows trusted Host itemization to write registered active inputs for the duration of its operation.
   * @param projectId - project whose active inputs can be written.
   * @param action - trusted itemization operation.
   * @returns the itemization result.
   */
  async withItemizationWriteLease<T>(projectId: ProjectId, action: () => Promise<T>): Promise<T> {
    const lease = { projectId, active: true }
    try {
      return await this.leases.run(lease, action)
    } finally {
      lease.active = false
    }
  }

  /** Synchronous ToolGuard callback. A denial cannot be relaxed by later policy. */
  readonly check: ToolGuard = (exec) => {
    if (!namedWriters.has(exec.name) && !/^(?:write|edit|patch)/.test(exec.name)) return undefined
    if (exec.name === 'str_replace_editor' && typeof exec.arguments === 'object'
      && exec.arguments !== null && 'command' in exec.arguments && exec.arguments.command === 'view') return undefined

    const projects = this.projects.protections()
    const session = exec.agent?.session
    const cwd = session === undefined ? this.workingDirectory.defaultDirectory : this.workingDirectory.get(session)
    const workspace = session?.header.cwd
    const args = writeTargets(exec.arguments)
    if (args.length === 0) return workspace !== undefined || projects.length > 0 ? unresolvedDenial : undefined

    const lease = this.leases.getStore()
    const checkPath = (path: string) => {
      const metadata = workspace === undefined ? [] : [join(workspace, '.modeling')]
      if ([...metadata, ...projects.map(project => project.metadata)]
        .some(dir => containsPath(dir, path) || containsPath(path, dir))) return metadataDenial
      for (const project of projects) {
        if (lease?.active && lease.projectId === project.projectId) continue
        if (project.readonlyPaths.some(entry => containsPath(entry, path) || containsPath(path, entry))) return baselineDenial
      }
      return undefined
    }

    for (const path of args) {
      if (exec.name === 'str_replace_editor' && !isAbsolute(path)) continue
      try {
        const lexical = checkPath(toolLexicalPath(cwd, path))
        if (lexical !== undefined) return lexical
        for (const resolved of toolPaths(cwd, path)) {
          const denial = checkPath(resolved)
          if (denial !== undefined) return denial
        }
      } catch (_error) {
        return unresolvedDenial
      }
    }
    return undefined
  }
}
