/** Read-only BAIC Graph canvas shape. */
import type { ShapeProps as GraphProps } from '../types.ts'
import { NodeWrapper } from './NodeWrapper.tsx'

/**
 * Renders the Graph shape without model mutations.
 * @param props - X6 node and its projected display data.
 * @returns the canvas content.
 */
export function Graph(props: GraphProps) {
  return <NodeWrapper {...props} badge="G" />
}
