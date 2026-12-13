/** Read-only BAIC Call canvas shape. */
import type { ShapeProps as CallProps } from '../types.ts'
import { NodeWrapper } from './NodeWrapper.tsx'

/**
 * Renders the Call shape without model mutations.
 * @param props - X6 node and its projected display data.
 * @returns the canvas content.
 */
export function Call(props: CallProps) {
  return <NodeWrapper {...props} badge="fx" />
}
