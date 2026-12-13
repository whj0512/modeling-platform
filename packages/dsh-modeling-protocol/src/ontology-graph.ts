/** Public GraphDB query and AntV G6 projection contracts. */
import { z } from 'zod'
import { projectIdSchema } from './identities.ts'
import { graphdbConfigSchema, graphdbSyncStatusSchema, relativePathSchema } from './projects.ts'

/** Requirement ontology namespace used by the graph view. */
export const REQUIREMENT_ONTOLOGY_NS = 'http://example.org/requirement-ontology#'
const origin = z.enum(['explicit', 'inferred', 'both'])
const originFilter = z.enum(['all', ...origin.options])

/** A bounded GraphDB request rooted by IRI or exact ontology identifier. */
export const graphdbG6QuerySchema = z.strictObject({
  projectId: projectIdSchema, root: z.string().min(1).max(2048).nullable().optional(),
  depth: z.int().min(1).max(3).default(1), origin: originFilter.default('all'),
  nodeTypes: z.array(z.string().min(1).max(2048)).max(50).readonly().default([]),
  predicates: z.array(z.string().min(1).max(2048)).max(100).readonly().default([]),
  nodeLimit: z.int().min(1).max(500).default(300), edgeLimit: z.int().min(1).max(2000).default(1000),
  includeProperties: z.boolean().default(true),
}).readonly()
/** Validated GraphDB query options. */
export type G6GraphRequest = z.infer<typeof graphdbG6QuerySchema>

/** A typed literal returned by the SPARQL results format. */
export const g6PropertySchema = z.object({
  value: z.string(), predicateIri: z.string(), datatype: z.string().optional(), language: z.string().optional(),
}).readonly()

/** G6 node data, provenance and display fields. */
export const g6NodeSchema = z.object({
  id: z.string(), type: z.literal('circle'),
  data: z.object({
    label: z.string(), name: z.string().nullable(), identifier: z.string().nullable(), description: z.string().nullable(),
    iri: z.string(), type: z.string(), typeIri: z.string().nullable(), rdfTypes: z.array(z.string()).readonly(),
    explicitTypes: z.array(z.string()).readonly(), inferredTypes: z.array(z.string()).readonly(),
    origin: z.enum([...origin.options, 'unknown']),
    properties: z.record(z.string(), z.array(g6PropertySchema).readonly()).readonly(), sourcePath: relativePathSchema.optional(),
  }).readonly(),
  style: z.object({
    size: z.literal(44), fill: z.string(), stroke: z.literal('#FFFFFF'), lineWidth: z.literal(2),
    label: z.literal(true), labelText: z.string(), labelPlacement: z.literal('bottom'),
  }).readonly(),
}).readonly()
/** G6 node with literal metadata. */
export type G6Node = z.infer<typeof g6NodeSchema>

/** G6 link with explicit and inferred statement membership. */
export const g6EdgeSchema = z.object({
  id: z.string(), source: z.string(), target: z.string(), type: z.literal('line'),
  data: z.object({
    relationType: z.string(), predicate: z.string(), predicateIri: z.string(), origin,
    isExplicit: z.boolean(), isInferred: z.boolean(),
  }).readonly(),
  style: z.object({
    stroke: z.string(), lineWidth: z.literal(2), lineDash: z.tuple([z.literal(6), z.literal(4)]).readonly().optional(),
    endArrow: z.literal(true), label: z.literal(true), labelText: z.string(),
  }).readonly(),
}).readonly()
/** G6 link with statement provenance. */
export type G6Edge = z.infer<typeof g6EdgeSchema>

/** Query bounds, truncation and the local GraphDB upload gate. */
export const g6GraphMetaSchema = z.object({
  root: z.string().nullable(), depth: z.number(), origin: originFilter, nodeCount: z.number(), edgeCount: z.number(),
  nodeLimit: z.number(), edgeLimit: z.number(), truncated: z.boolean(), propertiesTruncated: z.boolean(),
  includeProperties: z.boolean(), syncStatus: graphdbSyncStatusSchema,
}).readonly()
/** G6 query metadata. */
export type G6GraphMeta = z.infer<typeof g6GraphMetaSchema>

/** Complete G6 graph snapshot. */
export const g6GraphResponseSchema = z.object({
  nodes: z.array(g6NodeSchema).readonly(), edges: z.array(g6EdgeSchema).readonly(), meta: g6GraphMetaSchema,
}).readonly()
/** G6 query result. */
export type G6GraphResponse = z.infer<typeof g6GraphResponseSchema>

/** Valid GraphDB repository identifier matching server and workflow constraints. */
export const graphdbRepoIdSchema = z.string().min(1).max(128).regex(/^[\p{L}\p{N}_-]+$/u, 'Invalid GraphDB repository ID')

/** Metadata for one repository reported by GraphDB REST API. */
export const graphdbRepositorySummarySchema = z.strictObject({
  id: z.string().min(1),
  title: z.string(),
  readable: z.boolean(),
  writable: z.boolean(),
  state: z.string().optional(),
}).readonly()
/** Repository summary returned by GraphDB inspection. */
export type GraphdbRepositorySummary = z.infer<typeof graphdbRepositorySummarySchema>

/** Request to probe a GraphDB server and enumerate its repositories. */
export const graphdbListRepositoriesRequestSchema = z.strictObject({
  repoUrl: graphdbConfigSchema.unwrap().shape.repoUrl,
}).readonly()
/** Validated GraphDB server probe request. */
export type GraphdbListRepositoriesRequest = z.infer<typeof graphdbListRepositoriesRequestSchema>

/** Result of probing a GraphDB server for available repositories. */
export const graphdbListRepositoriesResponseSchema = z.strictObject({
  repoUrl: graphdbConfigSchema.unwrap().shape.repoUrl,
  reachable: z.boolean(),
  error: z.string().optional(),
  repositories: z.array(graphdbRepositorySummarySchema).readonly(),
}).readonly()
/** Server reachability and available repositories. */
export type GraphdbListRepositoriesResponse = z.infer<typeof graphdbListRepositoriesResponseSchema>

/** Request to create a new GraphDB repository on the selected server. */
export const graphdbCreateRepositoryRequestSchema = z.strictObject({
  repoUrl: graphdbConfigSchema.unwrap().shape.repoUrl,
  repoId: graphdbRepoIdSchema,
  title: z.string().max(256).optional(),
  ruleset: z.string().min(1).max(256).optional(),
  initializeSchema: z.boolean().optional(),
}).readonly()
/** Validated repository creation request. */
export type GraphdbCreateRepositoryRequest = z.infer<typeof graphdbCreateRepositoryRequestSchema>

/** Outcome of creating a new GraphDB repository. */
export const graphdbCreateRepositoryResponseSchema = z.strictObject({
  repoUrl: graphdbConfigSchema.unwrap().shape.repoUrl,
  repoId: graphdbRepoIdSchema,
  title: z.string(),
  created: z.literal(true),
  schemaInitialized: z.boolean(),
  schemaWarning: z.string().optional(),
}).readonly()
/** Created repository metadata and schema initialization status. */
export type GraphdbCreateRepositoryResponse = z.infer<typeof graphdbCreateRepositoryResponseSchema>
