/** Authenticated registration for GraphDB G6 projection and repository administration. */
import type { GraphdbAdminService } from '../ontology-graph/graphdb-admin-service.ts'
import type { GraphdbG6Service } from '../ontology-graph/graphdb-g6-service.ts'
import type { ModelingHostTransport } from './rpc-bridge.ts'

/**
 * Registers the GraphDB SELECT projection and repository management routes.
 * @param transport - Host lifecycle and authentication owner.
 * @param graph - project-scoped query service.
 * @param admin - GraphDB repository discovery and creation service.
 */
export function registerGraphRoutes(
  transport: ModelingHostTransport,
  graph: GraphdbG6Service,
  admin?: GraphdbAdminService,
): void {
  transport.register('modeling.graph.queryGraphdb', (request, { signal }) => graph.query(request, signal))
  if (admin === undefined) return
  transport.register('modeling.graph.listRepositories', (request, { signal }) => admin.listRepositories(request, signal))
  transport.register('modeling.graph.createRepository', (request, { signal }) => admin.createRepository(request, signal))
}
