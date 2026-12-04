/** Skill metadata for the logical catalog backed by the native Skill filesystem. */
import { z } from 'zod'

import { identifierSchema, jsonObjectSchema, recordSchemaVersionSchema, timestampSchema } from './common.ts'
import { relativePathSchema } from './projects.ts'

/** Pattern for native Skill names. */
export const KEBAB_SKILL_NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
/** Validates and brands the native directory name. */
export const skillNameSchema = z.string().regex(KEBAB_SKILL_NAME_RE).brand<'SkillName'>()
/** A validated native Skill name. */
export type SkillName = z.infer<typeof skillNameSchema>

/**
 * Checks a name against the native Skill naming rule.
 * @param name - candidate name.
 * @returns whether the name is already canonical.
 */
export function isValidKebabSkillName(name: string): name is SkillName {
  return KEBAB_SKILL_NAME_RE.test(name)
}

/**
 * Normalizes legacy punctuation and camel case without inventing an identity.
 * @param raw - legacy name.
 * @returns a canonical candidate, or an empty string when no name remains.
 */
export function normalizeToKebabName(raw: string): string {
  return raw
    .trim()
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/[_\s]+/g, '-')
    .replace(/[^a-zA-Z0-9-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .toLowerCase()
}

/** A logical folder in the Skill catalog. */
export const skillFolderRecordSchema = z.strictObject({
  recordSchemaVersion: recordSchemaVersionSchema,
  folderId: identifierSchema,
  parentId: identifierSchema.nullable(),
  name: z.string().min(1),
  order: z.int(),
  description: z.string().optional(),
}).readonly()
/** The persisted logical Skill folder. */
export type SkillFolderRecord = z.infer<typeof skillFolderRecordSchema>

/** Skill artifact and argument contracts. */
export const ioContractSchema = z.strictObject({
  inputs: z.array(z.string().min(1)).readonly(),
  outputs: z.array(z.string().min(1)).readonly(),
  params: jsonObjectSchema,
}).readonly()
/** Semantic artifact and parameter declarations. */
export type SkillIoContract = z.infer<typeof ioContractSchema>

/** A logical folder label with no path separators. */
export const skillFolderNameSchema = z.string().trim().min(1).max(128).regex(/^[^/\\\p{Cc}]+$/u)

/** The reserved destination for uncategorized native Skills. */
export const UNFILED_SKILL_FOLDER_ID = 'unfiled'

/** User-defined relationship to another cataloged Skill. */
export const skillRelationSchema = z.strictObject({
  skillName: skillNameSchema,
  label: z.string().min(1),
}).readonly()

/** Metadata owned by the modeling catalog for one native Skill. */
export const skillMetaRecordSchema = z.strictObject({
  recordSchemaVersion: recordSchemaVersionSchema,
  skillName: skillNameSchema,
  legacyId: z.string().min(1).optional(),
  folderId: identifierSchema,
  displayName: z.string().min(1),
  ioContract: ioContractSchema,
  securityLevel: z.enum(['read-only', 'workspace-write', 'privileged-auth']),
  status: z.enum(['active', 'archived']),
  customRelations: z.array(skillRelationSchema).readonly(),
  importedAt: timestampSchema,
}).readonly()
/** Versionless catalog metadata for a native Skill. */
export type SkillMetaRecord = z.infer<typeof skillMetaRecordSchema>

/** A native Skill as represented in the management tree. */
export const skillTreeEntrySchema = skillMetaRecordSchema.unwrap().extend({
  physicalStatus: z.enum(['present', 'missing']),
  source: z.string().min(1).nullable(),
  canDelete: z.boolean(),
}).readonly()
/** Native presence and source projected onto the persisted metadata. */
export type SkillTreeEntry = z.infer<typeof skillTreeEntrySchema>

/** Live projection shared by the initial RPC and ongoing SSE feed. */
export const skillTreeSnapshotSchema = z.strictObject({
  folders: z.array(skillFolderRecordSchema).readonly(),
  skillMeta: z.array(skillTreeEntrySchema).readonly(),
}).readonly()
/** The latest logical tree and native presence. */
export type SkillTreeSnapshot = z.infer<typeof skillTreeSnapshotSchema>

/** Portable paths displayed by the read-only package browser. */
export const skillPackageEntrySchema = z.strictObject({
  path: relativePathSchema,
  kind: z.enum(['file', 'directory']),
}).readonly()
/** One package file or directory. */
export type SkillPackageEntry = z.infer<typeof skillPackageEntrySchema>

/** A Skill or a logical subtree whose workflow references will be inspected. */
export const skillDeleteTargetSchema = z.union([
  z.strictObject({ skillName: skillNameSchema }).readonly(),
  z.strictObject({ folderId: identifierSchema }).readonly(),
])
/** Target accepted by the delete-impact reader. */
export type SkillDeleteTarget = z.infer<typeof skillDeleteTargetSchema>

/** Query attached to the raw streaming ZIP pre-check. */
export const skillUploadQuerySchema = z.strictObject({ folderId: identifierSchema.optional() }).readonly()

/** The pre-checked archive and the decision required to install it. */
export const skillImportPreviewSchema = z.strictObject({
  importId: identifierSchema,
  kebabName: skillNameSchema,
  legacyId: z.string().min(1).optional(),
  description: z.string().min(1),
  ioContract: ioContractSchema,
  existsOnDisk: z.boolean(),
  expiresAt: timestampSchema,
}).readonly()
/** Preview returned before the native Skill directory is touched. */
export type SkillImportPreview = z.infer<typeof skillImportPreviewSchema>

const invocationFlag = z.union([
  z.boolean(), z.literal(0), z.literal(1),
  z.string().regex(/^(?:true|false|yes|no|on|off|0|1)$/i),
])

/** Effective frontmatter fields accepted by the pinned native filesystem provider. */
export const skillImportFrontmatterSchema = z.looseObject({
  name: z.string().trim().min(1),
  description: z.string().trim().min(1),
  'disable-model-invocation': invocationFlag.optional(),
  'user-invocable': invocationFlag.optional(),
}).refine(data => !Object.hasOwn(data, 'disableModelInvocation') && !Object.hasOwn(data, 'userInvocable'))
