/** Read-only BAIC Condition canvas shape. */
import type { ShapeProps as ConditionProps } from '../types.ts'

/**
 * Renders the Condition shape without model mutations.
 * @param props - X6 node and its projected display data.
 * @returns the canvas content.
 */
export function Condition({ node }: ConditionProps) {
  const style = { ...node.getSize(), color: '#333', fontSize: 14, '--condition-stroke': '#333', '--condition-fill': '#fff' }
  return <div className="condition-node" style={style}>
    <div className="condition-node__rhombus"><div className="condition-node__rhombus-inner" /></div>
    <div className="condition-node__content">{node.getData().nodeName}</div>
    <span className="condition-node__branch-label condition-node__branch-label--yes">Yes</span>
    <span className="condition-node__branch-label condition-node__branch-label--no">No</span>
  </div>
}
