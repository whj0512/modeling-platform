/** Read-only BAIC Controller canvas shape. */
import type { ShapeProps as ControllerProps } from '../types.ts'
import { NodeWrapper } from './NodeWrapper.tsx'

/**
 * Renders the Controller shape without model mutations.
 * @param props - X6 node and its projected display data.
 * @returns the canvas content.
 */
export function Controller(props: ControllerProps) {
  return <NodeWrapper {...props} />
}
