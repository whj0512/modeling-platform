/** Read-only BAIC BaseObject canvas shape. */
import type { ShapeProps as BaseObjectProps } from '../types.ts'
import { BaseLifeline } from './BaseLifeline.tsx'

/**
 * Renders the BaseObject shape without model mutations.
 * @param props - X6 node and its projected display data.
 * @returns the canvas content.
 */
export function BaseObject({ node }: BaseObjectProps) {
  const { nodeName, className } = node.getData()
  return <BaseLifeline node={node} className="seq-lifeline" offset={50} stroke="#1890ff">
    <div className="seq-lifeline__header" style={{ borderColor: '#1890ff', backgroundColor: '#fff', height: 50 }}>
      <span className="seq-lifeline__label" style={{ color: '#1890ff' }}>{nodeName}:{className}</span>
    </div>
  </BaseLifeline>
}
