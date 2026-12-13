/** Read-only BAIC CombinedFragment canvas shape. */
import type { ShapeProps as CombinedFragmentProps } from '../types.ts'

/**
 * Renders the CombinedFragment shape without model mutations.
 * @param props - X6 node and its projected display data.
 * @returns the canvas content.
 */
export function CombinedFragment({ node }: CombinedFragmentProps) {
  const { nodeName, conditions = [], dividers } = node.getData()
  const size = node.getSize()
  const stroke = '#666'
  return <div className="seq-fragment" style={{ ...size, borderColor: stroke, backgroundColor: 'rgba(245, 245, 245, 0.5)' }}>
    <div className="seq-fragment__tag" style={{ borderColor: stroke, color: stroke }}>{nodeName}</div>
    {conditions[0] && <div className="seq-fragment__condition" style={{ color: stroke }}>[{conditions[0]}]</div>}
    <div className="seq-fragment__body">
      {conditions.slice(1).map((condition, index) => {
        const top = dividers?.[index] ?? (size.height - 28) * (index + 1) / conditions.length
        return <div key={index} className="seq-fragment__divider-group" style={{ top }}>
          <div className="seq-fragment__divider" style={{ borderColor: stroke }} />
          {condition && <span className="seq-fragment__divider-label" style={{ color: stroke }}>[{condition}]</span>}
        </div>
      })}
    </div>
  </div>
}
