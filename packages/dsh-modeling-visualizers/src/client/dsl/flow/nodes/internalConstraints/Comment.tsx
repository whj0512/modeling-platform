/** Read-only BAIC Comment canvas shape. */
import type { ShapeProps as CommentProps } from '../types.ts'
import { NodeWrapper } from './NodeWrapper.tsx'

/**
 * Renders the Comment shape without model mutations.
 * @param props - X6 node and its projected display data.
 * @returns the canvas content.
 */
export function Comment(props: CommentProps) {
  return <NodeWrapper {...props} badge="C">
    <div className="comment-content">{props.node.getData().comment}</div>
  </NodeWrapper>
}
