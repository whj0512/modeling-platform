/** Cordis registry for declarative domain packs and durable workspace selection. */
import { domainPackSpecSchema } from '@modeling/dsh-modeling-protocol'
import type { DomainPackSpec, ProjectId } from '@modeling/dsh-modeling-protocol'
import { projectError } from '../projects/path-safety.ts'
import type { ModelingProjectService } from '../projects/project-service.ts'
import type { ModelingHostTransport } from '../transport/rpc-bridge.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Domain packs contributed by Host extensions and selected by workspace. */
    modelingDomainPacks: ModelingDomainPackRegistry
  }
}

/** Holds active plugin contributions and binds a pack to a project. */
export class ModelingDomainPackRegistry {
  private readonly packs = new Map<string, DomainPackSpec>()

  /**
   * Uses the native project record for durable selection.
   * @param projects - project registry and serialized write owner.
   */
  constructor(private readonly projects: ModelingProjectService) {}

  /**
   * Registers an extension descriptor for its plugin lifetime.
   * @param candidate - grammar, ontology and guardrail metadata.
   * @returns an idempotent unregister function.
   */
  register(candidate: DomainPackSpec): () => void {
    const spec = domainPackSpecSchema.parse(candidate)
    if (this.packs.has(spec.id)) throw projectError('CONFLICT', 'Domain pack id is already registered', { packId: spec.id })
    this.packs.set(spec.id, spec)
    return () => {
      if (this.packs.get(spec.id) === spec) this.packs.delete(spec.id)
    }
  }

  /**
   * Lists active packs and resolves the project's selection.
   * @param projectId - workspace whose binding is requested.
   * @returns the catalog and the selected descriptor when available.
   */
  list(projectId: ProjectId) {
    const id = this.projects.get(projectId).domainPackId
    return {
      packs: [...this.packs.values()].sort((a, b) => a.id.localeCompare(b.id)),
      selected: id === undefined ? null : this.packs.get(id) ?? null,
    }
  }

  /**
   * Persists a registered pack or removes the binding to restore defaults.
   * @param projectId - workspace being configured.
   * @param packId - registered pack identity or null.
   * @param signal - request cancellation.
   * @returns the updated selection.
   */
  select(projectId: ProjectId, packId: string | null, signal: AbortSignal) {
    return this.projects.run(projectId, signal, async () => {
      if (packId !== null && !this.packs.has(packId)) throw projectError('NOT_FOUND', 'Domain pack is not registered', { packId })
      const { domainPackId, ...record } = this.projects.get(projectId)
      if ((domainPackId ?? null) !== packId) {
        await this.projects.save(packId === null ? record : { ...record, domainPackId: packId })
      }
      return this.list(projectId)
    })
  }
}

/**
 * Attaches authenticated domain pack selection routes.
 * @param transport - Host route owner.
 * @param registry - current registry for the plugin.
 */
export function registerDomainPackRoutes(transport: ModelingHostTransport, registry: ModelingDomainPackRegistry): void {
  transport.register('modeling.domainPacks.list', ({ projectId }) => Promise.resolve(registry.list(projectId)))
  transport.register('modeling.domainPacks.select', ({ projectId, packId }, { signal }) => registry.select(projectId, packId, signal))
}
