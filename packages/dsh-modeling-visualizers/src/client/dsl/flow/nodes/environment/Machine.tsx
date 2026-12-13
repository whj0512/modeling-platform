/** Read-only BAIC Machine canvas shape. */
import type { ShapeProps as MachineProps } from '../types.ts'
import { NodeWrapper } from './NodeWrapper.tsx'

/**
 * Renders the Machine shape without model mutations.
 * @param props - X6 node and its projected display data.
 * @returns the canvas content.
 */
export function Machine(props: MachineProps) {
  return <NodeWrapper {...props} />
}
