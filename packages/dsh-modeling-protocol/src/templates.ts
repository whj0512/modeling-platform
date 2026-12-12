/** Prompt templates and user slot drafts at the Host/Client boundary. */
import { z } from 'zod'

import { graphdbOperationSchema } from './audit.ts'
import { identifierSchema, jsonObjectSchema, recordSchemaVersionSchema } from './common.ts'
import { graphdbConfigSchema, graphdbSyncStatusSchema, relativePathSchema } from './projects.ts'
import { workflowIdSchema } from './identities.ts'
import { KEBAB_SKILL_NAME_RE, skillNameSchema } from './skills.ts'

/** File formats accepted by template input slots. */
export const templateFileFormatSchema = z.enum(['docx', 'pdf', 'md', 'ttl'])
/** Supported template input format. */
export type TemplateFileFormat = z.infer<typeof templateFileFormatSchema>

const template = {
  recordSchemaVersion: recordSchemaVersionSchema,
  templateId: identifierSchema,
  slashName: z.string().regex(KEBAB_SKILL_NAME_RE),
  label: z.string().min(1),
  aliases: z.array(z.string()).readonly(),
  autoContextBindings: z.array(z.enum(['workspace-root', 'chunks-json', 'relations-json', 'source-doc', 'mineru-md', 'graphdb-config'])).readonly(),
  userSlots: z.array(z.strictObject({
    key: identifierSchema,
    label: z.string().min(1),
    type: z.enum(['feature-select', 'file-select', 'text', 'multi-feature', 'auth-confirm']),
    required: z.boolean(),
    placeholder: z.string().optional(),
    fileFormats: z.array(templateFileFormatSchema).min(1).readonly().optional(),
  }).readonly()).readonly(),
  immutableGuardrails: z.array(z.string()).readonly(),
  expectedArtifacts: z.array(z.string()).readonly(),
  promptBodyTemplate: z.string().min(1),
  requiresExplicitAuth: z.strictObject({
    resourceKind: z.literal('graphdb'),
    operations: z.array(graphdbOperationSchema).min(1).readonly(),
    forbiddenByDefault: z.array(graphdbOperationSchema).readonly(),
  }).readonly().optional(),
  source: z.enum(['builtin', 'workflow']),
  workflowVersion: z.string().min(1).optional(),
}

/** Versioned prompt template targeting a native Skill or a workflow. */
export const promptTemplateSpecSchema = z.discriminatedUnion('targetKind', [
  z.strictObject({ ...template, targetKind: z.literal('workflow'), targetId: workflowIdSchema }).readonly(),
  z.strictObject({ ...template, targetKind: z.literal('skill'), targetId: skillNameSchema }).readonly(),
])
/** Persisted prompt template definition. */
export type PromptTemplateSpec = z.infer<typeof promptTemplateSpecSchema>

/** User-supplied inputs for Host-side prompt preparation. */
export const templateCompileDraftSchema = z.strictObject({
  templateId: identifierSchema,
  workspaceRoot: z.string().min(1),
  slots: jsonObjectSchema,
}).readonly()
/** Template input carried by preview and prepare operations. */
export type TemplateCompileDraft = z.infer<typeof templateCompileDraftSchema>

/** The session-bound workspace used to populate the slot bar. */
export const templateWorkspaceRequestSchema = z.strictObject({
  workspaceRoot: z.string().min(1),
  sessionId: z.string().min(1).optional(),
}).readonly()

/** A selectable feature resolved against an existing project entry. */
export const templateFeatureSchema = z.strictObject({
  label: z.string().min(1),
  markdown: relativePathSchema,
  directory: relativePathSchema.optional(),
}).readonly()

/** An existing file that can populate a file slot. */
export const templateFileSchema = z.strictObject({
  path: relativePathSchema,
  format: templateFileFormatSchema,
}).readonly()
/** Project-relative file with a supported input format. */
export type TemplateFile = z.infer<typeof templateFileSchema>

/** The active workspace inputs and local GraphDB synchronization status. */
export const templateAutoContextSchema = z.strictObject({
  workspaceRoot: z.string().min(1),
  workspaceName: z.string().min(1),
  chunksStatus: z.enum(['ready', 'missing', 'invalid']),
  featureCount: z.int().nonnegative(),
  features: z.array(templateFeatureSchema).readonly(),
  files: z.array(templateFileSchema).readonly(),
  sourceDoc: relativePathSchema.optional(),
  mineruMd: relativePathSchema.optional(),
  relationsPath: relativePathSchema.optional(),
  graphdbConfig: graphdbConfigSchema.optional(),
  graphdbStatus: graphdbSyncStatusSchema.unwrap().shape.status,
}).readonly()
/** Host-resolved inputs for template filling. */
export type TemplateAutoContext = z.infer<typeof templateAutoContextSchema>

/** The filename and Session destination for a streamed template input. */
export const templateInputUploadQuerySchema = z.strictObject({
  workspaceRoot: z.string().min(1),
  sessionId: z.string().min(1),
  templateId: identifierSchema,
  slotKey: identifierSchema,
  filename: relativePathSchema.refine(filename => !filename.includes('/') && filename.lastIndexOf('.') > 0
    && templateFileFormatSchema.safeParse(filename.split('.').at(-1)?.toLowerCase()).success,
  'Expected a DOCX, PDF, Markdown or TTL filename'),
}).readonly()
/** Request metadata for an uploaded template input. */
export type TemplateInputUploadQuery = z.infer<typeof templateInputUploadQuerySchema>
