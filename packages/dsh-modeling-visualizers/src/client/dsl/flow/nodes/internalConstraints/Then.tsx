/** Read-only BAIC Then canvas shape. */
import type { ShapeProps as ThenProps } from '../types.ts'

/**
 * Renders the Then shape without model mutations.
 * @param props - X6 node and its projected display data.
 * @returns the canvas content.
 */
export function Then({ node }: ThenProps) {
  const style = { ...node.getSize(), color: '#333', fontSize: 10, '--then-stroke': '#333', '--then-fill': '#fff' }
  return <div className="then-node" style={style}>
    <div className="then-node__shape"><div className="then-node__shape-inner" /></div>
    <div className="then-node__content">{node.getData().nodeName}</div>
  </div>
}
