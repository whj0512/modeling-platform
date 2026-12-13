/** Read-only BAIC Device canvas shape. */
import type { ShapeProps as DeviceProps } from '../types.ts'
import { NodeWrapper } from './NodeWrapper.tsx'

/**
 * Renders the Device shape without model mutations.
 * @param props - X6 node and its projected display data.
 * @returns the canvas content.
 */
export function Device(props: DeviceProps) {
  return <NodeWrapper {...props} />
}
