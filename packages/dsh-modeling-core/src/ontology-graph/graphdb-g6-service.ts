/** Bounded read-only GraphDB projection of explicit and implicit RDF statements. */
import { REQUIREMENT_ONTOLOGY_NS } from '@modeling/dsh-modeling-protocol'
import type { G6GraphRequest, G6GraphResponse, ModelingProjectRecord, ProjectId } from '@modeling/dsh-modeling-protocol'
import { z } from 'zod'
import { resolveReachableLoopbackUrl, sameGraphdbRepoUrl } from '../projects/loopback-url.ts'
import { assertActivePath, managedPath, projectError } from '../projects/path-safety.ts'
import type { ModelingProjectService } from '../projects/project-service.ts'
import type { ProjectVersionStore } from '../projects/version-store.ts'
import { fileStatus } from '../projects/workspace-files.ts'
import { itemizerEntryPath, readChunks } from '../templates/template-context.ts'
import { buildEdge, buildNode, localName, statementKey, statementOrigin } from './g6-builder.ts'
import type { NodeMetadata, Statement } from './g6-builder.ts'

const ns = REQUIREMENT_ONTOLOGY_NS
const implicit = 'FROM <http://www.ontotext.com/implicit>'
const commonProperties = ['identifier', 'name', 'description'].map(key => ns + key)
const binding = z.object({
  type: z.enum(['uri', 'literal', 'typed-literal', 'bnode']), value: z.string(),
  datatype: z.string().optional(), 'xml:lang': z.string().optional(),
})
const bindings = z.object({ results: z.object({ bindings: z.array(z.record(z.string(), binding)) }) })
type Row = z.infer<typeof bindings>['results']['bindings'][number]
type Select = (query: string, infer: boolean) => Promise<readonly Row[]>
type Destination = NonNullable<ModelingProjectRecord['graphdbConfig']>

function validIri(value: string) {
  return /^[a-z][a-z0-9+.-]*:[^<>"{}|^\\\x00-\x20\x7f]+$/iu.test(value)
    && !/\s/u.test(value) && !value.includes(String.fromCharCode(96))
}

function iri(value: string): string {
  if (!validIri(value)) throw projectError('INVALID_INPUT', 'Expected a valid absolute RDF IRI')
  return '<' + value + '>'
}

function ontologyFilter(values: readonly string[], field: string): Set<string> {
  return new Set(values.map((value) => {
    const candidate = /^[\p{L}\p{N}_][\p{L}\p{N}_.-]*$/u.test(value) ? ns + value : value
    if (!candidate.startsWith(ns) || candidate === ns || !validIri(candidate)) {
      throw projectError('INVALID_INPUT', 'Filter must belong to the requirement ontology', { field, value })
    }
    return candidate
  }))
}

function values(variable: string, terms: Iterable<string>) {
  return 'VALUES ?' + variable + ' { ' + [...terms].map(iri).join(' ') + ' }'
}

function rowIri(row: Row, key: string): string | undefined {
  const term = row[key]
  return term?.type === 'uri' && validIri(term.value) ? term.value : undefined
}

async function resolveRoot(select: Select, root: string | null | undefined): Promise<string | null> {
  if (root == null) return null
  const name = root.trim()
  if (name === '') throw projectError('INVALID_INPUT', 'A GraphDB root cannot be blank')
  if (/^[a-z][a-z0-9+.-]*:/i.test(name)) {
    iri(name)
    return name
  }
  for (const predicate of ['identifier', 'name'] as const) {
    const rows = await select('SELECT DISTINCT ?node WHERE { ?node <' + ns + predicate + '> ?val . FILTER(isIRI(?node) && STR(?val) = '
      + JSON.stringify(name) + ') } LIMIT 2', true)
    const candidates = new Set(rows.map(row => rowIri(row, 'node')).filter(value => value !== undefined))
    if (candidates.size > 1 && predicate === 'name') {
      const reqRows = await select('SELECT DISTINCT ?node WHERE { ?node a <' + ns + 'Requirement> ; <' + ns
        + 'name> ?val . FILTER(isIRI(?node) && STR(?val) = ' + JSON.stringify(name) + ') } LIMIT 2', true)
      const reqCandidates = new Set(reqRows.map(row => rowIri(row, 'node')).filter(value => value !== undefined))
      if (reqCandidates.size === 1) {
        const [onlyReq] = reqCandidates
        if (onlyReq !== undefined) return onlyReq
      }
    }
    if (candidates.size > 1) throw projectError('CONFLICT', 'The GraphDB identifier is ambiguous', { root: name })
    const [resolved] = candidates
    if (resolved !== undefined) return resolved
  }
  throw projectError('NOT_FOUND', 'GraphDB root was not found', { root: name })
}

async function discoverTypedNodes(select: Select, types: ReadonlySet<string>, limit: number) {
  const query = 'SELECT DISTINCT ?node WHERE { ' + values('type', types) + ' ?node a ?type . FILTER(isIRI(?node)) }'
    + ' ORDER BY ?node LIMIT ' + String(limit + 1)
  const rows = await select(query, true)
  const nodes: string[] = []
  const seen = new Set<string>()
  for (const row of rows.slice(0, limit)) {
    const node = rowIri(row, 'node')
    if (node !== undefined && !seen.has(node)) {
      seen.add(node)
      nodes.push(node)
    }
  }
  return { nodes, truncated: rows.length > limit }
}

async function collectEdgesAmong(
  select: Select, nodes: readonly string[], predicates: ReadonlySet<string>, request: G6GraphRequest,
) {
  const allowed = new Set(nodes)
  const statements = new Map<string, Statement>()
  let truncated = false
  const limit = request.edgeLimit + 1
  for (let offset = 0; offset < nodes.length; offset += 200) {
    const frontier = new Set(nodes.slice(offset, offset + 200))
    const [explicitRows, inferredRows] = await Promise.all([
      select(edgeQuery(frontier, predicates, false, limit), false),
      select(edgeQuery(frontier, predicates, true, limit), true),
    ])
    for (const [rows, inferred] of [[explicitRows, false], [inferredRows, true]] as const) {
      truncated ||= rows.length >= limit
      for (const row of rows.slice(0, limit)) {
        const source = rowIri(row, 'source')
        const predicate = rowIri(row, 'predicate')
        const target = rowIri(row, 'target')
        if (source === undefined || predicate === undefined || target === undefined || !predicate.startsWith(ns)
          || !allowed.has(source) || !allowed.has(target) || (predicates.size > 0 && !predicates.has(predicate))) continue
        const statement = { source, predicate, target, explicit: !inferred, inferred }
        const key = statementKey(statement)
        const previous = statements.get(key)
        if (previous === undefined) statements.set(key, statement)
        else if (inferred) previous.inferred = true
        else previous.explicit = true
      }
    }
  }
  const edges: Statement[] = []
  for (const statement of statements.values()) {
    if (request.origin !== 'all' && request.origin !== statementOrigin(statement)) continue
    if (edges.length === request.edgeLimit) {
      truncated = true
      break
    }
    edges.push(statement)
  }
  return { edges, truncated }
}

function graphEndpoint(destination: Destination) {
  const base = new URL(destination.repoUrl)
  if (!/^https?:$/.test(base.protocol) || base.username || base.password || base.search || base.hash
    || !/^[\p{L}\p{N}_-]+$/u.test(destination.repoId)) {
    throw projectError('INVALID_INPUT', 'Invalid GraphDB base address or repository name')
  }
  base.pathname = base.pathname.replace(/\/+$/, '') + '/repositories/' + encodeURIComponent(destination.repoId)
  return base
}

function edgeQuery(frontier: ReadonlySet<string> | null, predicates: ReadonlySet<string>, inferred: boolean, limit: number) {
  const pattern = frontier === null ? '?source ?predicate ?target .'
    : values('focus', frontier) + ' { ?focus ?predicate ?target . BIND(?focus AS ?source) }'
      + ' UNION { ?source ?predicate ?focus . BIND(?focus AS ?target) }'
  const filter = predicates.size === 0 ? '' : values('predicate', predicates)
  return 'SELECT DISTINCT ?source ?predicate ?target ' + (inferred ? implicit : '') + ' WHERE { ' + pattern + ' ' + filter
    + ' FILTER(isIRI(?source) && isIRI(?predicate) && isIRI(?target))'
    + ' FILTER(STRSTARTS(STR(?predicate), ' + JSON.stringify(ns) + ')) }'
    + ' ORDER BY ?source ?predicate ?target LIMIT ' + String(limit)
}

async function collectStatements(
  select: Select, request: G6GraphRequest, root: string | null, predicates: ReadonlySet<string>,
) {
  const statements = new Map<string, Statement>()
  const visited = new Set(root === null ? [] : [root])
  let frontier = root === null ? null : new Set([root])
  let truncated = false
  for (let depth = 0; depth < (root === null ? 1 : request.depth); depth++) {
    if (frontier?.size === 0) break
    const limit = request.edgeLimit + 1
    const [explicitRows, inferredRows] = await Promise.all([
      select(edgeQuery(frontier, predicates, false, limit), false),
      select(edgeQuery(frontier, predicates, true, limit), true),
    ])
    const neighbors = new Set<string>()
    for (const [rows, inferred] of [[explicitRows, false], [inferredRows, true]] as const) {
      truncated ||= rows.length >= limit
      for (const row of rows.slice(0, limit)) {
        const source = rowIri(row, 'source')
        const predicate = rowIri(row, 'predicate')
        const target = rowIri(row, 'target')
        if (source === undefined || predicate === undefined || target === undefined || !predicate.startsWith(ns)
          || (predicates.size > 0 && !predicates.has(predicate))) continue
        if (frontier !== null && !frontier.has(source) && !frontier.has(target)) continue
        const statement = { source, predicate, target, explicit: !inferred, inferred }
        const key = statementKey(statement)
        const previous = statements.get(key)
        if (previous === undefined) statements.set(key, statement)
        else if (inferred) previous.inferred = true
        else previous.explicit = true
        if (!visited.has(source)) neighbors.add(source)
        if (!visited.has(target)) neighbors.add(target)
      }
    }
    if (frontier === null) break
    const room = request.nodeLimit - visited.size
    if (neighbors.size > room) truncated = true
    frontier = new Set([...neighbors].sort().slice(0, room))
    for (const node of frontier) visited.add(node)
  }
  return { statements: [...statements.values()], truncated }
}

function boundedGraph(
  statements: readonly Statement[], request: G6GraphRequest, root: string | null, queryTruncated: boolean,
) {
  const nodes = new Set(root === null ? [] : [root])
  const edges: Statement[] = []
  let truncated = queryTruncated
  for (const statement of statements) {
    if (request.origin !== 'all' && request.origin !== statementOrigin(statement)) continue
    const missing = new Set([statement.source, statement.target].filter(node => !nodes.has(node)))
    if (nodes.size + missing.size > request.nodeLimit || edges.length === request.edgeLimit) {
      truncated = true
      continue
    }
    for (const node of missing) nodes.add(node)
    edges.push(statement)
  }
  return { nodes: [...nodes], edges, truncated }
}

async function loadMetadata(select: Select, nodes: readonly string[], includeProperties: boolean) {
  const metadata = new Map(nodes.map((node): [string, NodeMetadata] =>
    [node, { explicit: new Set(), inferred: new Set(), properties: new Map() }]))
  let remaining = Math.max(100, nodes.length * 50)
  let propertiesTruncated = false
  for (let offset = 0; offset < nodes.length; offset += 200) {
    const chunk = values('node', nodes.slice(offset, offset + 200))
    const typeQuery = (inferred: boolean) => 'SELECT DISTINCT ?node ?type ' + (inferred ? implicit : '')
      + ' WHERE { ' + chunk + ' ?node a ?type . FILTER(isIRI(?type) && STRSTARTS(STR(?type), ' + JSON.stringify(ns) + ')) }'
    const propertyFilter = includeProperties ? '' : values('predicate', commonProperties)
    const propertyQuery = 'SELECT DISTINCT ?node ?predicate ?value WHERE { ' + chunk + ' ' + propertyFilter
      + ' ?node ?predicate ?value . FILTER(isIRI(?predicate) && isLiteral(?value) && STRSTARTS(STR(?predicate), '
      + JSON.stringify(ns) + ')) } ORDER BY ?node ?predicate ?value LIMIT ' + String(remaining + 1)
    const [explicitRows, inferredRows, properties] = await Promise.all([
      select(typeQuery(false), false), select(typeQuery(true), true), select(propertyQuery, false),
    ])
    for (const [rows, kind] of [[explicitRows, 'explicit'], [inferredRows, 'inferred']] as const) {
      for (const row of rows) {
        const node = rowIri(row, 'node')
        const type = rowIri(row, 'type')
        if (node !== undefined && type?.startsWith(ns)) metadata.get(node)?.[kind].add(type)
      }
    }

    propertiesTruncated ||= properties.length > remaining
    for (const row of properties.slice(0, remaining)) {
      const node = rowIri(row, 'node')
      const predicate = rowIri(row, 'predicate')
      const literal = row.value
      if (node === undefined || predicate === undefined || !predicate.startsWith(ns)
        || literal === undefined || (literal.type !== 'literal' && literal.type !== 'typed-literal')) continue
      const propertiesByKey = metadata.get(node)?.properties
      if (propertiesByKey === undefined) continue
      const key = localName(predicate)
      const items = propertiesByKey.get(key) ?? []
      items.push({ value: literal.value, predicateIri: predicate,
        ...(literal.datatype === undefined ? {} : { datatype: literal.datatype }),
        ...(literal['xml:lang'] === undefined ? {} : { language: literal['xml:lang'] }),
      })
      propertiesByKey.set(key, items)
    }
    remaining -= Math.min(remaining, properties.length)
  }
  return { metadata, propertiesTruncated }
}

async function sourceIndex(root: string, signal: AbortSignal) {
  const sources = new Map<string, string>()
  const ambiguous = new Set<string>()
  const { chunks } = await readChunks(root, signal)
  for (const chunk of chunks ?? []) {
    signal.throwIfAborted()
    const path = itemizerEntryPath(chunk)
    if (path === undefined || !/\.md$/i.test(path)) continue
    try {
      assertActivePath(path)
      if (!(await fileStatus(managedPath(root, path)))?.isFile()) continue
    } catch (error) {
      if (signal.aborted) throw error
      // Missing or unsafe workspace links have no source jump target.
      continue
    }
    for (const value of [chunk.chunk_id, chunk.canonical_function_name, chunk.title]) {
      if (!value || ambiguous.has(value)) continue
      const previous = sources.get(value)
      if (previous !== undefined && previous !== path) {
        ambiguous.add(value)
        sources.delete(value)
      } else sources.set(value, path)
    }
  }
  return sources
}

/** Executes project-scoped SELECT queries and projects the result into G6. */
export class GraphdbG6Service {
  /**
   * Uses the existing workspace upload fingerprint as the query gate.
   * @param projects - project registry.
   * @param versions - local GraphDB drift detector.
   * @param defaultGraphdb - configured server and repository defaults.
   * @param timeoutMs - combined remote query budget.
   * @param http - injected HTTP function for deterministic tests.
   */
  constructor(
    private readonly projects: Pick<ModelingProjectService, 'get'>,
    private readonly versions: Pick<ProjectVersionStore, 'graphdbSyncStatus'>,
    private readonly defaultGraphdb: Destination,
    private readonly timeoutMs = 10_000,
    private readonly http: typeof fetch = fetch,
  ) {}

  /**
   * Reports drift including changes to the effective default GraphDB configuration.
   * @param projectId - project whose upload state is requested.
   * @param signal - caller cancellation.
   * @returns synchronization status and current configured destination.
   */
  async status(projectId: ProjectId, signal: AbortSignal) {
    const status = await this.versions.graphdbSyncStatus(projectId, signal)
    const graphdbConfig = this.projects.get(projectId).graphdbConfig ?? this.defaultGraphdb
    const last = status.syncRecord
    const staleDestination = last !== undefined
      && (!sameGraphdbRepoUrl(last.repoUrl, graphdbConfig.repoUrl) || last.repoId !== graphdbConfig.repoId)
    const syncStatus = staleDestination && !status.driftReasons?.includes('destination')
      ? { ...status, status: 'stale' as const, driftReasons: [...status.driftReasons ?? [], 'destination' as const] }
      : status
    return { syncStatus, graphdbConfig }
  }

  /**
   * Loads a bounded graph after the project has successfully uploaded its ABox.
   * @param request - validated query options.
   * @param signal - caller cancellation.
   * @returns G6 snapshot and upload state.
   */
  async query(request: G6GraphRequest, signal: AbortSignal): Promise<G6GraphResponse> {
    const predicates = ontologyFilter(request.predicates, 'predicates')
    const types = ontologyFilter(request.nodeTypes, 'nodeTypes')
    const { syncStatus } = await this.status(request.projectId, signal)
    const { depth, origin, nodeLimit, edgeLimit, includeProperties } = request
    const meta = { root: request.root ?? null, depth, origin, nodeLimit, edgeLimit, includeProperties, syncStatus }
    const uploaded = syncStatus.syncRecord
    if (uploaded === undefined) {
      return { nodes: [], edges: [], meta: { ...meta, nodeCount: 0, edgeCount: 0, truncated: false, propertiesTruncated: false } }
    }
    const project = this.projects.get(request.projectId)
    // A configuration edit may point to a repository where this project has never uploaded.
    const rawEndpoint = graphEndpoint(uploaded)
    const timeout = AbortSignal.timeout(this.timeoutMs)
    const stop = new AbortController()
    const control = AbortSignal.any([signal, timeout, stop.signal])
    const endpoint = this.http === fetch ? await resolveReachableLoopbackUrl(rawEndpoint, control) : rawEndpoint
    const select: Select = async (query, infer) => {
      try {
        const response = await this.http(endpoint, {
          method: 'POST', headers: { accept: 'application/sparql-results+json' },
          body: new URLSearchParams({ query, infer: String(infer) }), signal: control, redirect: 'error',
        })
        if (!response.ok) {
          await response.body?.cancel()
          throw new Error('GraphDB returned HTTP ' + String(response.status))
        }
        return bindings.parse(await response.json()).results.bindings
      } catch (_error) {
        signal.throwIfAborted()
        throw projectError('GRAPHDB_UNAVAILABLE', timeout.aborted ? 'GraphDB query timed out' : 'GraphDB query failed', {
          repoId: uploaded.repoId, reason: timeout.aborted ? 'timeout' : 'query-failed',
        })
      }
    }
    try {
      const root = await resolveRoot(select, request.root)
      let graph: { readonly nodes: readonly string[]; readonly edges: readonly Statement[]; readonly truncated: boolean }
      if (root === null && types.size > 0) {
        const discovered = await discoverTypedNodes(select, types, request.nodeLimit)
        if (discovered.nodes.length === 0) {
          return { nodes: [], edges: [], meta: { ...meta, root, nodeCount: 0, edgeCount: 0,
            truncated: discovered.truncated, propertiesTruncated: false } }
        }
        const between = await collectEdgesAmong(select, discovered.nodes, predicates, request)
        graph = { nodes: discovered.nodes, edges: between.edges, truncated: discovered.truncated || between.truncated }
      } else {
        const queried = await collectStatements(select, request, root, predicates)
        graph = boundedGraph(queried.statements, request, root, queried.truncated)
      }
      const [{ metadata, propertiesTruncated }, sources] = await Promise.all([
        loadMetadata(select, graph.nodes, includeProperties),
        sourceIndex(project.workspaceRoot, control),
      ])
      const nodes = [...metadata].flatMap(([node, data]) => {
        if (types.size > 0 && ![...types].some(type => data.explicit.has(type) || data.inferred.has(type))) return []
        return [buildNode(node, data, includeProperties, sources)]
      })
      const allowed = new Set(nodes.map(node => node.id))
      const edges = graph.edges.filter(edge => allowed.has(edge.source) && allowed.has(edge.target)).map(buildEdge)
      return { nodes, edges, meta: { ...meta, root, nodeCount: nodes.length, edgeCount: edges.length,
        truncated: graph.truncated, propertiesTruncated } }
    } catch (error) {
      signal.throwIfAborted()
      if (timeout.aborted) throw projectError('GRAPHDB_UNAVAILABLE', 'GraphDB query timed out', { repoId: uploaded.repoId, reason: 'timeout' })
      throw error
    } finally {
      stop.abort()
    }
  }
}
