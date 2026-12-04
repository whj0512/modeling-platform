/** Skill views that join native assets with workflow metadata. */
import { z } from 'zod'

import { skillNameSchema, skillPackageEntrySchema, skillTreeEntrySchema } from './skills.ts'
import { workflowRecordSchema } from './workflows.ts'

/** Read-only package metadata, file index and workflow references. */
export const skillDetailSchema = skillTreeEntrySchema.unwrap().extend({
  description: z.string().nullable(),
  invocation: z.strictObject({ modelInvocable: z.boolean(), userInvocable: z.boolean() }).readonly().nullable(),
  files: z.array(skillPackageEntrySchema).readonly(),
  workflows: z.array(workflowRecordSchema).readonly(),
}).readonly()
/** Details shown when a Skill is selected. */
export type SkillDetail = z.infer<typeof skillDetailSchema>

/** Edges in the graph of Skill assets and their workflow consumers. */
export const skillGraphEdgeSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('contract-flow'), from: skillNameSchema, to: skillNameSchema, artifacts: z.array(z.string()).readonly() }).readonly(),
  z.strictObject({ kind: z.literal('folder-sibling'), from: skillNameSchema, to: skillNameSchema, label: z.string().optional() }).readonly(),
  z.strictObject({ kind: z.literal('workflow-ref'), from: skillNameSchema, workflow: workflowRecordSchema }).readonly(),
])
/** One typed, directed contract/reference edge or undirected collaboration edge. */
export type SkillGraphEdge = z.infer<typeof skillGraphEdgeSchema>

/** Graph projection for the main Skill asset center. */
export const skillRelationGraphSchema = z.strictObject({
  nodes: z.array(skillTreeEntrySchema).readonly(),
  edges: z.array(skillGraphEdgeSchema).readonly(),
}).readonly()
/** Nodes and computed relationships visible in the catalog. */
export type SkillRelationGraph = z.infer<typeof skillRelationGraphSchema>
