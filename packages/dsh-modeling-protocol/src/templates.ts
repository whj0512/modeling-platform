/** Prompt templates and user slot drafts at the Host/Client boundary. */
import { z } from 'zod'

import { graphdbOperationSchema } from './audit.ts'
import { identifierSchema, jsonObjectSchema, recordSchemaVersionSchema } from './common.ts'
import { workflowIdSchema } from './identities.ts'
import { KEBAB_SKILL_NAME_RE, skillNameSchema } from './skills.ts'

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
