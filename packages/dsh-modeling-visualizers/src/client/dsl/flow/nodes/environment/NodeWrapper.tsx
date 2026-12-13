/** Read-only BAIC NodeWrapper canvas shape. */
import type { ShapeProps as NodeWrapperProps } from '../types.ts'

/**
 * Renders the NodeWrapper shape without model mutations.
 * @param props - X6 node and its projected display data.
 * @returns the canvas content.
 */
export function NodeWrapper({ node }: NodeWrapperProps) {
  return <div className="node-wrapper" style={{ ...node.getSize(), borderColor: '#333', backgroundColor: '#fff', color: '#333', fontSize: 12 }}>
    <div className="node-wrapper__rect" />
    <div className="node-wrapper__content">{node.getData().nodeName}</div>
  </div>
}
