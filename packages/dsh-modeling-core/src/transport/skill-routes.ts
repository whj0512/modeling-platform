/** Binds the native Skill change event and the authenticated catalog API. */
import type { Context } from '@deepseek-ai/cordis'

import type { ModelingSkillCatalogService } from '../skills/catalog-service.ts'
import type { ModelingHostTransport } from './rpc-bridge.ts'

/**
 * Starts cold reconciliation and listens for debounced changes from the native registry.
 * @param ctx - Host plugin context that owns the event listener.
 * @param catalog - recipient of native discovery changes.
 * @returns the initial reconciliation, which completes before exposing the routes.
 */
export async function bindNativeSkillSync(ctx: Context, catalog: ModelingSkillCatalogService): Promise<void> {
  const lifetime = new AbortController()
  ctx.effect(() => {
    let timer: NodeJS.Timeout | undefined
    const dispose = ctx.on('skills/change', () => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        void catalog.reconcileWithNativeCatalog(lifetime.signal).catch((error: unknown) => {
          if (!lifetime.signal.aborted) ctx.logger.error('Native Skill reconciliation failed', { error })
        })
      }, 200)
    })
    return () => {
      lifetime.abort()
      clearTimeout(timer)
      dispose()
    }
  }, 'modeling-skills: native catalog sync')
  await catalog.reconcileWithNativeCatalog(lifetime.signal)
}

/**
 * Registers the exact catalog endpoints and the live tree stream.
 * @param transport - owner-authenticated Host transport.
 * @param catalog - manager of metadata and native package access.
 */
export function registerSkillRoutes(transport: ModelingHostTransport, catalog: ModelingSkillCatalogService): void {
  transport.register('modeling.skills.getTreeSnapshot', () => Promise.resolve(catalog.getTreeSnapshot()))
  transport.register('modeling.skills.createFolder', (input, { signal }) => catalog.createFolder(input, signal))
  transport.register('modeling.skills.renameFolder', (input, { signal }) => catalog.renameFolder(input, signal))
  transport.register('modeling.skills.deleteFolder', ({ folderId }, { signal }) => catalog.deleteFolder(folderId, signal))
  transport.register('modeling.skills.moveSkill', (input, { signal }) => catalog.moveSkill(input, signal))
  transport.register('modeling.skills.getDetail', ({ skillName }, { signal }) => catalog.getDetail(skillName, signal))
  transport.register('modeling.skills.readPackageFile', async ({ skillName, path }, { signal }) => ({
    content: await catalog.readPackageFile(skillName, path, signal),
  }))
  transport.register('modeling.skills.getRelationGraph', (_input, { signal }) => Promise.resolve(catalog.getRelationGraph(signal)))
  transport.register('modeling.skills.setCustomRelations', (input, { signal }) => catalog.setCustomRelations(input, signal))
  transport.register('modeling.skills.inspectDeleteImpact', input => Promise.resolve(catalog.inspectDeleteImpact(input)))
  transport.register('modeling.skills.archiveSkill', ({ skillName }, { signal }) => catalog.setStatus(skillName, 'archived', signal))
  transport.register('modeling.skills.restoreSkill', ({ skillName }, { signal }) => catalog.setStatus(skillName, 'active', signal))
  transport.register('modeling.skills.deleteSkill', ({ skillName }, { signal }) => catalog.deleteSkill(skillName, signal))
  transport.register('modeling.skills.commitImport', (input, { signal }) => catalog.commitImport(input, signal))
  transport.register('modeling.skills.cancelImport', ({ importId }, { signal }) => catalog.cancelImport(importId, signal))
  transport.registerSse('/api/modeling/stream/skills', (_request, emit, signal) =>
    catalog.subscribe((value) => { emit('skills', { ok: true, value }) }, signal))
}
