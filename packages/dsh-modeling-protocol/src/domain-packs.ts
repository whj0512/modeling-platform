/** Declarative descriptor and project selection for Cordis domain extensions. */
import { z } from 'zod'
import { identifierSchema, jsonObjectSchema } from './common.ts'

/** Registered resources and the identifier of a Skill-owned grammar validator. */
export const domainPackSpecSchema = z.strictObject({
  id: identifierSchema, name: z.string().min(1), grammarValidator: z.string().min(1),
  tboxPaths: z.array(z.string().min(1)).readonly(), shaclPaths: z.array(z.string().min(1)).readonly(),
  relationTaxonomy: jsonObjectSchema, defaultGuardrails: z.array(z.string()).readonly(),
}).readonly()
/** Registered domain extension metadata. */
export type DomainPackSpec = z.infer<typeof domainPackSpecSchema>

/** Registry listing with the project's selected pack, if loaded. */
export const domainPackSelectionSchema = z.strictObject({
  packs: z.array(domainPackSpecSchema).readonly(), selected: domainPackSpecSchema.nullable(),
}).readonly()
