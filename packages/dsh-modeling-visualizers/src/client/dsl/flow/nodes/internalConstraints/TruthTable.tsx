/** Read-only BAIC TruthTable canvas shape. */
import type { ShapeProps as TruthTableProps } from '../types.ts'
import { NodeWrapper } from './NodeWrapper.tsx'

/**
 * Renders the TruthTable shape without model mutations.
 * @param props - X6 node and its projected display data.
 * @returns the canvas content.
 */
export function TruthTable(props: TruthTableProps) {
  return <NodeWrapper {...props} badge="tf" />
}
