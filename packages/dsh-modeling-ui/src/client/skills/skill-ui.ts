/** Shared labels and presentation helpers for the Skill panel. */
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import { MODELING_ERROR_CODES, UNFILED_SKILL_FOLDER_ID } from '@modeling/dsh-modeling-protocol'
import type { ModelingFailure, SkillFolderRecord } from '@modeling/dsh-modeling-protocol'

/** Harness translator used by the Skill panel's children. */
export type SkillTranslator = PropsLocale<'modeling'>['t']

/** Localizes failures without passing Host diagnostics into UI copy. */
export const skillErrorKeys = {
  [MODELING_ERROR_CODES.INVALID_INPUT]: 'errorInput',
  [MODELING_ERROR_CODES.NOT_FOUND]: 'errorMissing',
  [MODELING_ERROR_CODES.CONFLICT]: 'errorConflict',
  [MODELING_ERROR_CODES.INTERNAL]: 'errorGeneric',
  [MODELING_ERROR_CODES.ORIGINAL_BASELINE_IMMUTABLE]: 'errorGeneric',
  [MODELING_ERROR_CODES.SKILL_IN_USE]: 'errorReferenced',
  [MODELING_ERROR_CODES.ZIP_SLIP_REJECTED]: 'errorZip',
  [MODELING_ERROR_CODES.AUTHORIZATION_REQUIRED]: 'errorGeneric',
  [MODELING_ERROR_CODES.EXPLICIT_AUTH_REQUIRED]: 'errorGeneric',
  [MODELING_ERROR_CODES.WORKFLOW_CYCLE_DETECTED]: 'errorGeneric',
  [MODELING_ERROR_CODES.MISSING_AUTH_GATE]: 'errorGeneric',
  [MODELING_ERROR_CODES.INVALID_WORKFLOW]: 'errorGeneric',
  [MODELING_ERROR_CODES.WORKFLOW_BLOCKED]: 'errorGeneric',
  [MODELING_ERROR_CODES.ENVIRONMENT_DSL_REQUIRED]: 'errorInput',
  [MODELING_ERROR_CODES.GRAPHDB_UNAVAILABLE]: 'errorGeneric',
} as const satisfies Readonly<Record<ModelingFailure['code'], string>>

/** A localized operation failure label. */
export type SkillErrorKey = typeof skillErrorKeys[keyof typeof skillErrorKeys]

/**
 * Returns the display label for a persisted folder.
 * @param folder - logical folder.
 * @param t - Harness locale translator.
 * @returns display label.
 */
export function folderLabel(folder: SkillFolderRecord, t: SkillTranslator): string {
  return folder.folderId === UNFILED_SKILL_FOLDER_ID && folder.name === '未分类' ? t('unfiled') : folder.name
}

/**
 * Joins labels for the destination picker even when names repeat in different folders.
 * @param folders - folders from the current catalog.
 * @param t - Harness locale translator.
 * @returns a path label per folder id.
 */
export function folderPaths(folders: readonly SkillFolderRecord[], t: SkillTranslator): ReadonlyMap<string, string> {
  const byId = new Map(folders.map(folder => [folder.folderId, folder]))
  return new Map(folders.map((folder) => {
    const labels = [folderLabel(folder, t)]
    const seen = new Set([folder.folderId])
    let ancestor = folder.parentId
    while (ancestor !== null && !seen.has(ancestor)) {
      const parent = byId.get(ancestor)
      if (parent === undefined) break
      labels.unshift(folderLabel(parent, t))
      seen.add(ancestor)
      ancestor = parent.parentId
    }
    return [folder.folderId, labels.join(' / ')]
  }))
}
