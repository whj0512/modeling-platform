/** Read-only BAIC Start canvas shape. */
import type { ShapeProps as StartProps } from '../types.ts'

/**
 * Renders the Start shape without model mutations.
 * @param props - X6 node and its projected display data.
 * @returns the canvas content.
 */
export function Start({ node }: StartProps) {
  const style = { ...node.getSize(), color: '#333', fontSize: 10, '--start-stroke': '#333', '--start-fill': '#686666' }
  return <div className="start-node" style={style}>
    <div className="start-node__shape"><div className="start-node__shape-inner" /></div>
    <div className="start-node__content">{node.getData().nodeName}</div>
  </div>
}
