/** G6 interaction policy. Canvas painting and layout are owned by the runtime. */
import { Renderer } from '@antv/g-canvas'
import type { Graph, GraphOptions, IPointerEvent, IKeyboardEvent } from '@antv/g6'

const zoomKey = 'modeling-graph-zoom'

/** @param container - measured canvas owner. @returns animation-free, manually painted graph options. */
export function graphOptions(container: HTMLElement): GraphOptions {
  return {
    container, autoResize: false, animation: false, zoomRange: [0.0001, 2], padding: 56,
    renderer: () => new Renderer({ enableAutoRendering: false }),
    node: {
      style: { labelFontSize: 13, labelLineHeight: 18 },
      state: { active: { lineWidth: 4, stroke: '#2865CE', halo: true }, neighborActive: { lineWidth: 3, stroke: '#87AAE8' } },
    },
    edge: { style: { draggable: true }, state: { active: { lineWidth: 4 }, neighborActive: { lineWidth: 3 } } },
    behaviors: [
      { type: 'drag-canvas', animation: false, enable: (event: IPointerEvent | IKeyboardEvent) =>
        'targetType' in event && (event.targetType === 'canvas' || event.targetType === 'edge') },
      { type: 'zoom-canvas', key: zoomKey, animation: false, origin: [container.clientWidth / 2, container.clientHeight / 2] },
      { type: 'drag-element', animation: false },
    ],
  }
}

/** @param graph - active G6 instance. @param el - current container. */
export function resizeGraph(graph: Graph, el: HTMLElement) {
  graph.setSize(el.clientWidth, el.clientHeight)
  graph.updateBehavior({ key: zoomKey, origin: [el.clientWidth / 2, el.clientHeight / 2] })
}
