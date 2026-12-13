/** Read-only BAIC State canvas shape. */
import type { ShapeProps as StateProps } from '../types.ts'

/**
 * Renders the State shape without model mutations.
 * @param props - X6 node and its projected display data.
 * @returns the canvas content.
 */
export function State({ node }: StateProps) {
  const { nodeName, dynamic, normal } = node.getData()
  const style = { ...node.getSize(), minWidth: 120, minHeight: 80, color: '#333', fontSize: 12, '--state-stroke': '#333', '--state-fill': '#fff' }
  return <div className="state-node" style={style}>
    <div className="state-node__header">{nodeName}</div>
    <div className="state-node__content">
      {dynamic?.length ? <div className="state-node__detail">
        {dynamic.map((value, index) => <div key={index} className="state-node__row state-node__row--during">{value}</div>)}
      </div> : null}
      {normal?.length ? <div className="state-node__detail">
        {normal.map((value, index) => <div key={index} className="state-node__row">{value}</div>)}
      </div> : null}
    </div>
    <div className="state-node__badge"><span className="state-node__badge-text">S</span></div>
  </div>
}
