/** Pure projection boundary between Host RBG data and transient X6 cells. */
import type { ModelingRpcResult } from '@modeling/dsh-modeling-protocol'
import type { Ports } from './connections.ts'
import type { DisplayData } from '../nodes/types.ts'

/** Validated Host projection. */
export type Model = Extract<ModelingRpcResult<'modeling.dsl.toGraph'>, { ok: true }>['value']['graphJson']
/** Local element identity and complete properties for inspection and quoting. */
export interface ElementSummary {
  readonly elementType: string
  readonly elementName: string
  readonly summary: string
}

type Point = { readonly x: number; readonly y: number }
/** React shape layout. */
export interface DiagramNode extends Point {
  readonly id: string
  readonly width: number
  readonly height: number
  readonly shape: string
  readonly data: DisplayData
  readonly detail: ElementSummary
  readonly ports?: Ports
  readonly zIndex?: number
}

/** Edges may be anchored on nodes or on a time axis. */
export interface DiagramEdge {
  readonly source: string | Point
  readonly target: string | Point
  readonly sourcePort?: string
  readonly targetPort?: string
  readonly backward?: boolean
  readonly isReturn?: boolean
  readonly label: string
  readonly detail: ElementSummary
  readonly vertices?: readonly Point[]
}

/** One display list per projection. */
export interface Diagram {
  readonly nodes: readonly DiagramNode[]
  readonly edges: readonly DiagramEdge[]
}

/**
 * Retains complete domain properties while omitting layout-only fields.
 * @param elementType - domain kind.
 * @param elementName - human-readable identifier.
 * @param properties - relevant fields, including arrays.
 * @returns serializable selection.
 */
export function describe(elementType: string, elementName: string, properties: object): ElementSummary {
  return { elementType, elementName, summary: JSON.stringify(properties, null, 2) }
}
