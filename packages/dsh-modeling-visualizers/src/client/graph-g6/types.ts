/** Workbench integration points. All navigation stays with the owning session. */
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { G6Node, G6Edge, ModelingRpcRequest, ModelingRpcResult, ModelingProjectRecord, GraphdbSyncStatus, ProjectId } from '@modeling/dsh-modeling-protocol'

/** Localized workbench labels. */
export type Translate = PropsLocale<'modelingFiles'>['t']
/** Selection forwarded to the workbench composer bridge. */
export type Element = G6Node | G6Edge
/** Navigation callbacks never dispatch an upload or perform a write. */
export interface GraphdbRelationshipPanelProps {
  readonly projectId: ProjectId
  readonly sessionId: string
  readonly t: Translate
  readonly signal: AbortSignal
  readonly transport: {
    readonly call: (endpoint: 'modeling.graph.queryGraphdb', request: ModelingRpcRequest<'modeling.graph.queryGraphdb'>,
      signal: AbortSignal) => Promise<ModelingRpcResult<'modeling.graph.queryGraphdb'>>
  }
  readonly graphdbConfig: NonNullable<ModelingProjectRecord['graphdbConfig']>
  readonly syncStatus: GraphdbSyncStatus
  readonly initialRoot?: string
  readonly onPrepareUpload: () => void
  readonly onOpenSettings: () => void
  readonly openResource: (address: string) => void
  readonly onJumpToRequirement: (node: G6Node) => void
  readonly onQuoteElement?: (element: Element) => void
  readonly onTriggerAction?: (element: Element, source?: G6Node) => void
}
