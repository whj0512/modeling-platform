/** Read-only BAIC BaseLifeline canvas shape. */
import type { ShapeProps as BaseLifelineProps } from '../types.ts'
import type { ReactNode } from 'react'

/**
 * Renders the BaseLifeline shape without model mutations.
 * @param props - X6 node and its projected display data.
 * @returns the canvas content.
 */
export function BaseLifeline({ node, className, offset, children, stroke = '#4a90d9' }: BaseLifelineProps & {
  readonly className: string
  readonly offset: number
  readonly stroke?: string
  readonly children: ReactNode
}) {
  const size = node.getSize()
  return <div className={'seq-base-lifeline ' + className} style={size}>
    {children}
    <div className="seq-base-lifeline__line" style={{ height: size.height - offset, borderLeftColor: stroke }} />
  </div>
}
