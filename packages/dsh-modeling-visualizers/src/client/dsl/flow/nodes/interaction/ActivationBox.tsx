/** Read-only BAIC ActivationBox canvas shape. */
import type { ShapeProps as ActivationBoxProps } from '../types.ts'

/**
 * Renders the ActivationBox shape without model mutations.
 * @param props - X6 node and its projected display data.
 * @returns the canvas content.
 */
export function ActivationBox({ node }: ActivationBoxProps) {
  return <div className="seq-activation" style={{ ...node.getSize(), borderColor: '#4a90d9', backgroundColor: 'rgba(74, 144, 217, 0.15)' }} />
}
