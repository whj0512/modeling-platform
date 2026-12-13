/** Read-only BAIC Actor canvas shape. */
import type { ShapeProps as ActorProps } from '../types.ts'
import { BaseLifeline } from './BaseLifeline.tsx'

/**
 * Renders the Actor shape without model mutations.
 * @param props - X6 node and its projected display data.
 * @returns the canvas content.
 */
export function Actor({ node }: ActorProps) {
  return <BaseLifeline node={node} className="seq-actor" offset={100}>
    <div className="seq-actor__icon" style={{ height: 80 }}>
      <svg viewBox="0 0 40 55" width="36" height="50" fill="none" stroke="#4a90d9" strokeWidth="2"
        strokeLinecap="round" strokeLinejoin="round">
        <circle cx="20" cy="8" r="7" />
        <line x1="20" y1="15" x2="20" y2="35" />
        <line x1="8" y1="24" x2="32" y2="24" />
        <line x1="20" y1="35" x2="10" y2="52" />
        <line x1="20" y1="35" x2="30" y2="52" />
      </svg>
    </div>
    <div className="seq-actor__label" style={{ color: '#4a90d9' }}>{node.getData().nodeName}</div>
  </BaseLifeline>
}
