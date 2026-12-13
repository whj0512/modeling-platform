/** Batch layer paints into the next frame, after G6 finishes its model updates. */
import type { Graph } from '@antv/g6'

/** @param graph - manually rendered instance. @param overlay - update loading ring position. @returns paint scheduler. */
export function canvasPainter(graph: Graph, overlay: () => void) {
  let frame = 0
  function request() {
    if (frame) return
    frame = requestAnimationFrame(() => {
      frame = 0
      if (!graph.destroyed && graph.rendered) {
        for (const layer of Object.values(graph.getCanvas().getLayers())) layer.render()
        overlay()
      }
    })
  }
  return { request, dispose: () => { cancelAnimationFrame(frame) } }
}
