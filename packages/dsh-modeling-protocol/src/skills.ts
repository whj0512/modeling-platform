/** Skill metadata for the logical catalog backed by the native Skill filesystem. */
import { z } from 'zod'

import { identifierSchema, jsonObjectSchema, recordSchemaVersionSchema, timestampSchema } from './common.ts'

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
