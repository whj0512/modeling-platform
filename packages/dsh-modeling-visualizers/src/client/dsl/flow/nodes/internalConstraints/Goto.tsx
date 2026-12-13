/** Read-only BAIC Goto canvas shape. */
import type { ShapeProps as GotoProps } from '../types.ts'

/**
 * Renders the Goto shape without model mutations.
 * @param props - X6 node and its projected display data.
 * @returns the canvas content.
 */
export function Goto({ node }: GotoProps) {
  const style = { ...node.getSize(), color: '#333', fontSize: 14, '--goto-stroke': '#333', '--goto-fill': '#fff' }
  return <div className="goto-node" style={style}>
    <div className="goto-node__shape"><div className="goto-node__shape-inner" /></div>
    <div className="goto-node__content">{node.getData().nodeName}</div>
  </div>
}
