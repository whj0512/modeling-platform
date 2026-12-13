/** Read-only BAIC ControlUnit canvas shape. */
import type { ShapeProps as ControlUnitProps } from '../types.ts'
import { NodeWrapper } from './NodeWrapper.tsx'

/**
 * Renders the ControlUnit shape without model mutations.
 * @param props - X6 node and its projected display data.
 * @returns the canvas content.
 */
export function ControlUnit(props: ControlUnitProps) {
  return <NodeWrapper {...props} />
}
