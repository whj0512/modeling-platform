/** Read-only BAIC FunctionalModule canvas shape. */
import type { ShapeProps as FunctionalModuleProps } from '../types.ts'
import { NodeWrapper } from './NodeWrapper.tsx'

/**
 * Renders the FunctionalModule shape without model mutations.
 * @param props - X6 node and its projected display data.
 * @returns the canvas content.
 */
export function FunctionalModule(props: FunctionalModuleProps) {
  return <NodeWrapper {...props} />
}
