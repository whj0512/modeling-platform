/** Read-only model projections and DSL document editing contracts. */
import { z } from 'zod'
import { timestampSchema } from './common.ts'
import { projectIdSchema } from './identities.ts'
import { relativePathSchema, sha256Schema } from './projects.ts'

/** The four modeling views supported by the Host. */
export const dslDimensionSchema = z.enum(['IBD', 'ESD', 'SC', 'UI'])
/** A supported DSL modeling dimension. */
export type DslDimension = z.infer<typeof dslDimensionSchema>

const point = z.object({ x: z.number(), y: z.number() }).readonly()
const size = z.object({ width: z.number().positive(), height: z.number().positive() })
const component = z.object({
  id: z.string(), name: z.string(),
  type: z.enum(['machine', 'human', 'device', 'controller', 'control-unit', 'functional-module']),
})
const interaction = z.object({
  name: z.string(), sender: z.string(), receiver: z.string(), message: z.string(), type: z.enum(['signal', 'event']),
}).readonly()
const connector = z.object({
  id: z.string(), source: z.string(), target: z.string(), interactions: z.array(interaction).readonly(),
}).readonly()
const ibdComponent = component.extend({
  render_config: point.unwrap().extend(size.shape).readonly(),
  ports: z.array(z.never()).readonly().optional(), requirementID: z.string().optional(),
  timer: z.strictObject({}).readonly().optional(), controlPeriod: z.number().optional(),
}).readonly()

/** IBD RBG consumed by the environment model importer. */
export const ibdGraphSchema = z.object({
  id: z.string(), desc: z.string(), graph_type: z.literal('IBD'),
  components: z.array(ibdComponent).readonly(),
  connectors: z.array(connector).readonly(),
  connects: z.array(connector).readonly(),
}).readonly()

const esdComponent = component.extend({ ...point.unwrap().shape, ...size.shape }).readonly()
const esdInteraction = z.object({
  id: z.string(), name: z.string(), sender: esdComponent, receiver: esdComponent, source: point, target: point,
  message: z.object({
    message: z.string(), params: z.array(z.never()).readonly(), stereotype: z.literal('base'), returnType: z.string(),
    msgType: z.enum(['signal', 'event']), isReturn: z.boolean(),
  }).readonly(),
}).readonly()
const esdScope = z.object({ condition: z.string().nullable(), interactions: z.array(esdInteraction).readonly() }).readonly()
const esdRelation = z.object({
  id: z.string(), type: z.enum(['alt', 'loop', 'par']), ...point.unwrap().shape, ...size.shape,
  scope: z.union([z.array(esdScope).readonly(), z.array(z.array(esdInteraction).readonly()).readonly()]),
}).readonly()
const esdAtomic = z.object({ type: z.literal('atomic'), data: esdInteraction }).readonly()
const esdAlt = z.object({ type: z.literal('alt'), id: z.string() }).readonly()
const esdLoop = z.object({ type: z.literal('loop'), id: z.string(), condition: z.string() }).readonly()
const esdPar = z.object({ type: z.literal('par'), id: z.string() }).readonly()
const esdBranch = z.object({ condition: z.string().nullable() }).readonly()
/** Recursive ESD statement with nested fragment scopes. */
export type EsdNode =
  | z.infer<typeof esdAtomic>
  | z.infer<typeof esdAlt> & { readonly scope: readonly (z.infer<typeof esdBranch> & { readonly children: readonly EsdNode[] })[] }
  | z.infer<typeof esdLoop> & { readonly children: readonly EsdNode[] }
  | z.infer<typeof esdPar> & { readonly blocks: readonly (readonly EsdNode[])[] }

const esdNode: z.ZodType<EsdNode> = z.lazy(() => z.union([
  esdAtomic,
  esdAlt.unwrap().extend({
    scope: z.array(esdBranch.unwrap().extend({ children: z.array(esdNode).readonly() }).readonly()).readonly(),
  }).readonly(),
  esdLoop.unwrap().extend({ children: z.array(esdNode).readonly() }).readonly(),
  esdPar.unwrap().extend({ blocks: z.array(z.array(esdNode).readonly()).readonly() }).readonly(),
]))

/** ESD data including the flattened interaction and fragment indexes. */
export const esdGraphSchema = z.object({
  id: z.string(), name: z.string(), graph_type: z.literal('ESD'),
  components: z.array(esdComponent).readonly(), interactions: z.array(esdInteraction).readonly(),
  interactionRelations: z.array(esdRelation).readonly(), children: z.array(esdNode).readonly(),
}).readonly()

const node = z.object({ id: z.string(), name: z.string(), desc: z.string(), ...point.unwrap().shape, ...size.shape })
const transition = z.object({ id: z.string(), name: z.string(), desc: z.string(),
  source_node: z.string(), target_node: z.string(), condition: z.string(),
})
const action = z.object({
  pre_think_time: z.number(), post_think_time: z.number(), express: z.string(), type: z.string(),
}).readonly()
const scNode = node.extend({
  type_name: z.enum(['start', 'state', 'condition', 'call']),
  label: z.string(), render_config: point.unwrap().extend(size.shape).readonly(),
  ports: z.object({ items: z.array(z.object({
    group: z.enum(['top', 'bottom']), id: z.string(),
  }).readonly()).readonly() }).readonly(),
  is_init_node: z.boolean(), is_finish_node: z.boolean(),
  input_transitions: z.array(z.string()).readonly(), output_transitions: z.array(z.string()).readonly(),
  entry_action_list: z.array(action).readonly().optional(), during_action_list: z.array(action).readonly().optional(),
  exit_action_list: z.array(action).readonly().optional(), condition: z.string().optional(),
  branch_yes: z.string().nullable().optional(), branch_no: z.string().nullable().optional(),
  params_list: z.array(z.object({ label: z.string(), value: z.number() }).readonly()).readonly().optional(),
  in_list: z.array(z.string()).readonly().optional(), return_list: z.array(z.string()).readonly().optional(),
  script: z.string().optional(), enable_inverse: z.boolean().optional(), inverse_script: z.string().optional(),
}).readonly()

/** Statechart RBG with node links, actions and render geometry. */
export const scGraphSchema = z.object({
  id: z.string(), name: z.string(), desc: z.string(), graph_type: z.literal('SC'),
  nodes: z.array(scNode).readonly(), transitions: z.array(transition.extend({
    type_name: z.literal('transition'), loop_times: z.number(), sourcePort: z.string(), targetPort: z.string(),
    vertices: z.array(point).readonly(),
  }).readonly()).readonly(),
}).readonly()

const variant = z.object({ variant_id: z.string(), display_text: z.string(), condition: z.string() }).readonly()
const widget = z.object({
  id: z.string(), widget_id: z.string(), type: z.string(), name: z.string(), action: z.string(),
  action_type: z.string(), target: z.string().nullable(), condition: z.string(), display_variants: z.array(variant).readonly(),
}).readonly()

/** DialogMap graph including widgets and navigation transitions. */
export const uiGraphSchema = z.object({
  id: z.string(), name: z.string(), desc: z.string(), graph_type: z.literal('UI'), entry_node: z.string(),
  nodes: z.array(node.extend({
    type: z.enum(['entry', 'page']), type_name: z.enum(['entry', 'page']), widgets: z.array(widget).readonly().optional(),
  }).readonly()).readonly(),
  transitions: z.array(transition.extend({
    trigger: z.string(), trigger_type: z.string(), data_carried: z.array(z.string()).readonly(),
  }).readonly()).readonly(),
}).readonly()

/** Requests a projection of in-memory DSL text, optionally within a feature. */
export const dslToGraphRequestSchema = z.strictObject({
  projectId: projectIdSchema.optional(), filePath: relativePathSchema.optional(), dimension: dslDimensionSchema,
  dslText: z.string(), environmentDsl: z.string().optional(),
}).readonly()

const projection = z.object({ environmentPath: relativePathSchema.optional(), warnings: z.array(z.string()).readonly() })
/** Couples the requested dimension to its RBG payload. */
export const dslToGraphResponseSchema = z.discriminatedUnion('dimension', [
  projection.extend({ dimension: z.literal('IBD'), graphJson: ibdGraphSchema }).readonly(),
  projection.extend({ dimension: z.literal('ESD'), graphJson: esdGraphSchema }).readonly(),
  projection.extend({ dimension: z.literal('SC'), graphJson: scGraphSchema }).readonly(),
  projection.extend({ dimension: z.literal('UI'), graphJson: uiGraphSchema }).readonly(),
])

/** Request to save the exact editor text with an optional content precondition. */
export const dslSaveFileRequestSchema = z.strictObject({
  projectId: projectIdSchema, relPath: relativePathSchema, dslText: z.string(), expectedSha256: sha256Schema.optional(),
}).readonly()

/** Receipt for an atomic DSL write. */
export const dslSaveFileResponseSchema = z.strictObject({
  relPath: relativePathSchema, sha256: sha256Schema, savedAt: timestampSchema,
}).readonly()
