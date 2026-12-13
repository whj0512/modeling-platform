/** Canonical dsh-resource addresses without Node or browser URL globals. */
import { z } from 'zod'

import { projectIdSchema, runIdSchema } from './identities.ts'
import { relativePathSchema } from './projects.ts'
import { artifactDiffSelectionSchema, artifactDiffSnapshotSchema, projectGraphSnapshotSchema, workspaceWorkbenchSnapshotSchema } from './workbench.ts'
import { workflowRunCheckpointSchema } from './workflows.ts'

const prefix = 'dsh-resource://modeling/'

/** Supported modeling view and live-run address forms. */
export const modelingResourceAddressSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('workflow-run'), runId: runIdSchema }).readonly(),
  z.strictObject({ kind: z.literal('rtm'), projectId: projectIdSchema, feature: relativePathSchema.optional() }).readonly(),
  // GraphDB sync status stream for the relationship view in the modeling workbench.
  z.strictObject({ kind: z.literal('graph'), projectId: projectIdSchema }).readonly(),
  z.strictObject({ kind: z.literal('workbench'), projectId: projectIdSchema }).readonly(),
  z.strictObject({ ...artifactDiffSelectionSchema.unwrap().shape, kind: z.literal('diff') }).readonly(),
])
/** Parsed modeling address. */
export type ModelingResourceAddress = z.infer<typeof modelingResourceAddressSchema>

/** Supported snapshot payloads on the unified modeling resource stream. */
export const modelingResourcePayloadSchema = z.union([
  workflowRunCheckpointSchema, workspaceWorkbenchSnapshotSchema, projectGraphSnapshotSchema, artifactDiffSnapshotSchema,
])
/** Data sent in a successful modeling resource frame. */
export type ModelingResourcePayload = z.infer<typeof modelingResourcePayloadSchema>

/**
 * Encodes an address for the shared resource router.
 * @param address - validated resource address.
 * @returns canonical resource URI.
 */
export function buildModelingResourceUri(address: ModelingResourceAddress): string {
  const base = prefix + address.kind + '/'
  switch (address.kind) {
    case 'workflow-run': return base + encodeURIComponent(address.runId)
    case 'workbench':
    case 'graph': return base + encodeURIComponent(address.projectId)
    case 'rtm': return base + encodeURIComponent(address.projectId)
      + (address.feature === undefined ? '' : '?feature=' + encodeURIComponent(address.feature))
    case 'diff': return base + encodeURIComponent(address.projectId)
      + '?left=' + encodeURIComponent(address.left) + '&right=' + encodeURIComponent(address.right) + '&mode=' + address.mode
      + (address.relPath === undefined ? '' : '&relpath=' + encodeURIComponent(address.relPath))
    default: return assertNever(address)
  }
}

function assertNever(value: never): never {
  throw new TypeError('Unknown modeling resource kind: ' + String(value))
}

/**
 * Parses addresses with exact ownership and rejects ambiguous components.
 * @param uri - address supplied by a client, transcript or bookmark.
 * @returns a validated address, or undefined for malformed/foreign URIs.
 */
export function parseModelingResourceUri(uri: string): ModelingResourceAddress | undefined {
  if (!uri.startsWith(prefix) || /[\s#]/.test(uri)) return undefined
  const match = /^([a-z-]+)\/([^/?#]+)(?:\?([^#?]+))?$/.exec(uri.slice(prefix.length))
  if (match?.[1] === undefined || match[2] === undefined) return undefined
  try {
    const kind = match[1]
    const identity = decodeURIComponent(match[2])
    const query = new Map<string, string>()
    for (const parameter of match[3]?.split('&') ?? []) {
      const pair = /^([a-z]+)=([^=]+)$/.exec(parameter)
      if (pair?.[1] === undefined || pair[2] === undefined || query.has(pair[1])) return undefined
      query.set(pair[1], decodeURIComponent(pair[2]))
    }
    if (query.has('kind') || query.has('runid') || query.has('projectid')) return undefined
    const fields = Object.fromEntries(query)
    const relPath = query.get('relpath')
    delete fields.relpath
    const outcome = modelingResourceAddressSchema.safeParse(kind === 'workflow-run'
      ? { kind, runId: identity, ...fields }
      : { kind, projectId: identity, ...fields, ...(relPath === undefined ? {} : { relPath }) })
    return outcome.success ? outcome.data : undefined
  } catch (_error) {
    // Invalid percent escape sequences are malformed input.
    return undefined
  }
}
