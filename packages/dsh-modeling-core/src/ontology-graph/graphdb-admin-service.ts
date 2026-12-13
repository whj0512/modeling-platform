/** Host-side GraphDB repository discovery and creation over authenticated RPC. */
import { readFile } from 'node:fs/promises'
import type {
  GraphdbCreateRepositoryRequest, GraphdbCreateRepositoryResponse, GraphdbListRepositoriesRequest, GraphdbListRepositoriesResponse,
  GraphdbRepositorySummary,
} from '@modeling/dsh-modeling-protocol'
import { z } from 'zod'

import { resolveReachableLoopbackUrl } from '../projects/loopback-url.ts'
import { projectError } from '../projects/path-safety.ts'

const DEFAULT_RULESET = 'rdfsplus-optimized'
const DEFAULT_BASE_URL = 'http://example.org/owlim#'
const DEFAULT_PROBE_TIMEOUT_MS = 5_000
const DEFAULT_CREATE_TIMEOUT_MS = 60_000

const remoteRepositorySchema = z.object({
  id: z.string().min(1),
  title: z.string().nullish(),
  readable: z.boolean().optional(),
  writable: z.boolean().optional(),
  state: z.string().nullish(),
})

/** Pair of local ontology Turtle files optionally seeded into a newly created repository. */
export interface GraphdbSchemaSource {
  readonly name: string
  readonly path: string
}

/**
 * Validates and normalizes a GraphDB service base URL without credentials, query or fragment.
 * @param raw - user-supplied GraphDB service address.
 * @returns parsed URL with trailing path slashes trimmed.
 */
export function normalizeGraphdbBaseUrl(raw: string): URL {
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    throw projectError('INVALID_INPUT', 'Invalid GraphDB base address')
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:')
    || url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '') {
    throw projectError('INVALID_INPUT', 'GraphDB base address must be an HTTP(S) URL without credentials, query or fragment')
  }
  const trimmedPath = url.pathname.replace(/\/+$/, '')
  url.pathname = trimmedPath === '' ? '/' : trimmedPath
  return url
}

function displayBaseUrl(url: URL): string {
  const path = url.pathname === '/' ? '' : url.pathname.replace(/\/+$/, '')
  return url.origin + path
}

function escapeTurtleString(value: string): string {
  return value.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('\r', '\\r').replaceAll('\n', '\\n')
}

function normalizeRuleset(value: string): string {
  return value.replaceAll('\\', '/')
}

/**
 * Renders a GraphDB 11.4 SailRepository Turtle configuration for POST /rest/repositories.
 * @param options - repository identifier, display title and inference ruleset.
 * @returns Turtle document ready for multipart form upload.
 */
export function buildGraphdbRepoConfigTurtle(options: {
  readonly repoId: string
  readonly title: string
  readonly ruleset: string
}): string {
  const repoId = escapeTurtleString(options.repoId)
  const title = escapeTurtleString(options.title)
  const ruleset = escapeTurtleString(normalizeRuleset(options.ruleset))
  const baseUrl = escapeTurtleString(DEFAULT_BASE_URL)
  return [
    '@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#>.',
    '@prefix rep: <http://www.openrdf.org/config/repository#>.',
    '@prefix sr: <http://www.openrdf.org/config/repository/sail#>.',
    '@prefix sail: <http://www.openrdf.org/config/sail#>.',
    '@prefix graphdb: <http://www.ontotext.com/config/graphdb#>.',
    '',
    '[] a rep:Repository ;',
    `    rep:repositoryID "${repoId}" ;`,
    `    rdfs:label "${title}" ;`,
    '    rep:repositoryImpl [',
    '        rep:repositoryType "graphdb:SailRepository" ;',
    '        sr:sailImpl [',
    '            sail:sailType "graphdb:Sail" ;',
    '            graphdb:read-only "false" ;',
    `            graphdb:ruleset "${ruleset}" ;`,
    '            graphdb:disable-sameAs "true" ;',
    '            graphdb:check-for-inconsistencies "false" ;',
    '            graphdb:entity-id-size "32" ;',
    '            graphdb:enable-context-index "false" ;',
    '            graphdb:enablePredicateList "true" ;',
    '            graphdb:enable-fts-index "false" ;',
    '            graphdb:fts-indexes ("default" "iri") ;',
    '            graphdb:fts-string-literals-index "default" ;',
    '            graphdb:fts-iris-index "none" ;',
    '            graphdb:query-timeout "0" ;',
    '            graphdb:throw-QueryEvaluationException-on-timeout "false" ;',
    '            graphdb:query-limit-results "0" ;',
    `            graphdb:base-URL "${baseUrl}" ;`,
    '            graphdb:defaultNS "" ;',
    '            graphdb:imports "" ;',
    '            graphdb:repository-type "file-repository" ;',
    '            graphdb:storage-folder "storage" ;',
    '            graphdb:entity-index-size "10000000" ;',
    '            graphdb:in-memory-literal-properties "true" ;',
    '            graphdb:enable-literal-index "true" ;',
    '        ]',
    '    ] .',
    '',
  ].join('\n')
}

function appendPath(base: URL, suffix: string): URL {
  const target = new URL(base.href)
  const prefix = target.pathname === '/' ? '' : target.pathname.replace(/\/+$/, '')
  target.pathname = prefix + suffix
  return target
}

function summarizeError(error: unknown, timedOut: boolean): string {
  if (timedOut) return 'Connection timed out'
  if (error instanceof Error) {
    const cause = 'cause' in error && error.cause instanceof Error ? error.cause.message : ''
    return cause !== '' && cause !== error.message ? `${error.message} (${cause})` : error.message
  }
  return 'GraphDB service is unreachable'
}

/** Probes GraphDB endpoints, lists repositories and creates new repositories on demand. */
export class GraphdbAdminService {
  /**
   * @param resolveSchemaFiles - resolves installed TBox/SHACL Turtle files for optional repo initialization.
   * @param fetchImpl - HTTP client injected in unit tests.
   * @param probeTimeoutMs - timeout for repository listing probes.
   * @param createTimeoutMs - timeout for repository creation and schema upload.
   */
  constructor(
    private readonly resolveSchemaFiles: (signal: AbortSignal) => Promise<readonly GraphdbSchemaSource[]> = () => Promise.resolve([]),
    private readonly fetchImpl: typeof globalThis.fetch = globalThis.fetch,
    private readonly probeTimeoutMs = DEFAULT_PROBE_TIMEOUT_MS,
    private readonly createTimeoutMs = DEFAULT_CREATE_TIMEOUT_MS,
  ) {}

  /**
   * Probes a GraphDB server and returns its repositories without throwing on network unreachability.
   * @param request - server base URL.
   * @param signal - caller cancellation.
   * @returns reachability status and discovered repositories.
   */
  async listRepositories(
    request: GraphdbListRepositoriesRequest,
    signal: AbortSignal,
  ): Promise<GraphdbListRepositoriesResponse> {
    const base = normalizeGraphdbBaseUrl(request.repoUrl)
    const repoUrl = displayBaseUrl(base)
    const timeout = AbortSignal.timeout(this.probeTimeoutMs)
    const control = AbortSignal.any([signal, timeout])
    try {
      const reachableBase = this.fetchImpl === globalThis.fetch
        ? await resolveReachableLoopbackUrl(base, control)
        : base
      const endpoint = appendPath(reachableBase, '/rest/repositories')
      const response = await this.fetchImpl(endpoint, {
        method: 'GET',
        redirect: 'error',
        signal: control,
        headers: { accept: 'application/json' },
      })
      if (!response.ok) {
        await response.body?.cancel()
        return {
          repoUrl, reachable: false, error: 'GraphDB returned HTTP ' + String(response.status), repositories: [],
        }
      }
      const raw: unknown = await response.json()
      const parsed = z.array(remoteRepositorySchema).safeParse(raw)
      if (!parsed.success) {
        return {
          repoUrl, reachable: false, error: 'Unexpected GraphDB repository response format', repositories: [],
        }
      }
      const repositories: GraphdbRepositorySummary[] = parsed.data
        .map(item => ({
          id: item.id,
          title: item.title ?? '',
          readable: item.readable ?? true,
          writable: item.writable ?? true,
          ...(item.state == null || item.state === '' ? {} : { state: item.state }),
        }))
        .sort((left, right) => {
          if (left.writable !== right.writable) return left.writable ? -1 : 1
          return left.id.localeCompare(right.id)
        })
      return { repoUrl, reachable: true, repositories }
    } catch (error) {
      if (signal.aborted) throw error
      return { repoUrl, reachable: false, error: summarizeError(error, timeout.aborted), repositories: [] }
    }
  }

  /**
   * Creates a new GraphDB repository after verifying it does not already exist.
   * @param request - target server, repository ID, optional title/ruleset and schema initialization flag.
   * @param signal - caller cancellation.
   * @returns created repository metadata.
   */
  async createRepository(
    request: GraphdbCreateRepositoryRequest,
    signal: AbortSignal,
  ): Promise<GraphdbCreateRepositoryResponse> {
    const base = normalizeGraphdbBaseUrl(request.repoUrl)
    const repoUrl = displayBaseUrl(base)
    const repoId = request.repoId.trim()
    const title = (request.title ?? '').trim()
    const ruleset = (request.ruleset ?? DEFAULT_RULESET).trim() || DEFAULT_RULESET

    const existing = await this.listRepositories({ repoUrl }, signal)
    if (!existing.reachable) {
      throw projectError('GRAPHDB_UNAVAILABLE', existing.error ?? 'GraphDB service is unreachable', { repoUrl })
    }
    if (existing.repositories.some(repo => repo.id === repoId)) {
      throw projectError('CONFLICT', 'GraphDB repository already exists: ' + repoId, { repoId })
    }

    const timeout = AbortSignal.timeout(this.createTimeoutMs)
    const control = AbortSignal.any([signal, timeout])
    const reachableBase = this.fetchImpl === globalThis.fetch
      ? await resolveReachableLoopbackUrl(base, control)
      : base
    const configTurtle = buildGraphdbRepoConfigTurtle({ repoId, title, ruleset })
    const form = new FormData()
    form.append('config', new Blob([configTurtle], { type: 'text/turtle' }), 'repo-config.ttl')

    let createResponse: Response
    try {
      createResponse = await this.fetchImpl(appendPath(reachableBase, '/rest/repositories'), {
        method: 'POST', redirect: 'error', signal: control, body: form,
      })
    } catch (error) {
      if (signal.aborted) throw error
      throw projectError('GRAPHDB_UNAVAILABLE', summarizeError(error, timeout.aborted), { repoUrl, repoId })
    }
    if (!createResponse.ok) {
      const detail = (await createResponse.text().catch(() => '')).trim().slice(0, 300)
      if (createResponse.status === 409) {
        throw projectError('CONFLICT', detail || 'GraphDB repository already exists: ' + repoId, { repoId })
      }
      throw projectError('GRAPHDB_UNAVAILABLE',
        'GraphDB rejected repository creation (HTTP ' + String(createResponse.status) + ')' + (detail === '' ? '' : ': ' + detail),
        { repoUrl, repoId, status: String(createResponse.status) })
    }
    await createResponse.body?.cancel()

    let schemaInitialized = false
    let schemaWarning: string | undefined
    if (request.initializeSchema !== false) {
      const schemaOutcome = await this.initializeSchema(reachableBase, repoId, control, signal)
      schemaInitialized = schemaOutcome.initialized
      schemaWarning = schemaOutcome.warning
    }

    return {
      repoUrl, repoId, title, created: true, schemaInitialized,
      ...(schemaWarning === undefined ? {} : { schemaWarning }),
    }
  }

  private async initializeSchema(
    reachableBase: URL,
    repoId: string,
    control: AbortSignal,
    callerSignal: AbortSignal,
  ): Promise<{ readonly initialized: boolean; readonly warning?: string }> {
    const sources = await this.resolveSchemaFiles(control)
    if (sources.length === 0) {
      return { initialized: false, warning: 'TBox/SHACL ontology files were not found in the installed graphdb-upload Skill' }
    }
    const endpoint = appendPath(reachableBase, '/repositories/' + encodeURIComponent(repoId) + '/statements')
    try {
      for (const source of sources) {
        const bytes = await readFile(source.path, { signal: control })
        const response = await this.fetchImpl(endpoint, {
          method: 'POST',
          redirect: 'error',
          signal: control,
          headers: { 'content-type': 'text/turtle; charset=utf-8' },
          body: new Uint8Array(bytes),
        })
        if (!response.ok) {
          const detail = (await response.text().catch(() => '')).trim().slice(0, 200)
          return {
            initialized: false,
            warning: `Failed to initialize ${source.name} (HTTP ${String(response.status)})${detail === '' ? '' : ': ' + detail}`,
          }
        }
        await response.body?.cancel()
      }
      return { initialized: true }
    } catch (error) {
      if (callerSignal.aborted) throw error
      return {
        initialized: false,
        warning: 'Repository created, but TBox/SHACL initialization failed: ' + summarizeError(error, false),
      }
    }
  }
}
