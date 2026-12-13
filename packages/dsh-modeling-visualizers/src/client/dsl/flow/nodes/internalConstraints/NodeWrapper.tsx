/** Read-only BAIC NodeWrapper canvas shape. */
import type { ShapeProps as NodeWrapperProps } from '../types.ts'
import type { ReactNode } from 'react'

/**
 * Renders the NodeWrapper shape without model mutations.
 * @param props - X6 node and its projected display data.
 * @returns the canvas content.
 */
export function NodeWrapper({ node, badge, children }: NodeWrapperProps & { readonly badge: string; readonly children?: ReactNode }) {
  return <div className="node-wrapper" style={{ ...node.getSize(), borderColor: '#333', backgroundColor: '#fff', color: '#333', fontSize: 14 }}>
    <div className="node-wrapper__rect">
      <div className="node-wrapper__badge"><span className="node-wrapper__badge-text">{badge}</span></div>
    </div>
    <div className="node-wrapper__content">{children ?? node.getData().nodeName}</div>
  </div>
}
