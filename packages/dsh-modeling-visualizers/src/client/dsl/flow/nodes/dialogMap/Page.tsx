/** Read-only BAIC Page canvas shape. */
import type { ShapeProps as PageProps } from '../types.ts'

/**
 * Renders the Page shape without model mutations.
 * @param props - X6 node and its projected display data.
 * @returns the canvas content.
 */
export function Page({ node }: PageProps) {
  const { nodeName, comment, widgets } = node.getData()
  const style = { ...node.getSize(), color: '#1f2937', fontSize: 12, '--dialog-page-stroke': '#333', '--dialog-page-fill': '#f3f4f6' }
  return <div className="dialog-page-node" style={style}>
    <div className="dialog-page-node__header">{nodeName}</div>
    <div className="dialog-page-node__content">
      {comment && <div className="dialog-page-node__comment">{comment}</div>}
      {widgets?.length ? <div className="dialog-page-node__detail">
        {widgets.map((value, index) => <div key={index} className="dialog-page-node__row">{value}</div>)}
      </div> : null}
    </div>
    <div className="dialog-page-node__badge"><span className="dialog-page-node__badge-text">P</span></div>
  </div>
}
