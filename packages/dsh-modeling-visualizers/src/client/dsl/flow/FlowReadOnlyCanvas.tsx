/** Disposable X6 projection with navigation and inspection only. */
import { Graph } from '@antv/x6'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { useEffect, useRef, useState } from 'react'
import { edgeConfig } from './strategies/connections.ts'
import { importGraphFromJSON } from './strategies/index.ts'
import type { ElementSummary, Model } from './strategies/types.ts'
import type { Translate } from '../types.ts'

interface FlowReadOnlyCanvasProps {
  readonly model: Model
  readonly t: Translate
  readonly select: (element: ElementSummary | null) => void
  readonly selected: ElementSummary | null
  readonly quote: () => void
}

function fit(graph: Graph | null) {
  if (graph?.getCellCount()) graph.zoomToFit({ padding: 28, maxScale: 1.2 })
}

/**
 * Mounts a fresh graph per projection. Unmounting destroys all X6 resources.
 * @param props - projection, locale and quotation callbacks.
 * @returns read-only canvas and keyboard-accessible navigation.
 */
export function FlowReadOnlyCanvas({ model, select, selected, quote, t }: FlowReadOnlyCanvasProps) {
  const viewport = useRef<HTMLElement>(null)
  const host = useRef<HTMLDivElement>(null)
  const graphRef = useRef<Graph | null>(null)
  const [failure, setFailure] = useState('')
  useEffect(() => {
    const container = host.current
    const frame = viewport.current
    if (!container || !frame) return
    setFailure('')
    const graph = new Graph({
      container, interacting: false, panning: true, async: false,
      mousewheel: { enabled: true, modifiers: ['ctrl', 'meta'], minScale: 0.05, maxScale: 4 },
      connecting: { allowBlank: false, validateMagnet: () => false },
    })
    graphRef.current = graph
    const details = new Map<string, ElementSummary>()
    try {
      const { nodes, edges } = importGraphFromJSON(model)
      if (!nodes.length) setFailure(t('dslInvalid'))
      for (const { detail, id, ...node } of nodes) {
        const cell = graph.addNode({ ...node, id: 'node:' + id })
        details.set(cell.id, detail)
      }
      for (const item of edges) {
        const edge = graph.addEdge(edgeConfig(model.graph_type, item))
        details.set(edge.id, item.detail)
      }
      graph.on('cell:click', ({ cell }) => { select(details.get(cell.id) ?? null) })
      graph.on('blank:click', () => { select(null) })
    } catch (error) {
      setFailure(error instanceof Error ? error.message : t('error'))
    }
    // X6 writes pixel dimensions to its mount. Only the outer flex item tracks the sidebar.
    const observer = new ResizeObserver(() => {
      const { clientWidth, clientHeight } = frame
      if (!clientWidth || !clientHeight) return
      graph.resize(clientWidth, clientHeight)
      fit(graph)
    })
    observer.observe(frame)
    return () => {
      observer.disconnect()
      graphRef.current = null
      graph.dispose()
    }
  }, [model, select, t])

  const kind = model.graph_type === 'UI' ? 'sc' : model.graph_type.toLowerCase()
  return <section ref={viewport} className={'modeling-dsl-flow modeling-dsl-flow--' + kind}>
    <div className="modeling-dsl-canvas" ref={host} />
    <nav className="modeling-dsl-tools" aria-label={t('dslVisual')}>
      <Button size="sm" aria-label={t('dslZoomOut')} onClick={() => { graphRef.current?.zoom(-0.15) }}>−</Button>
      <Button size="sm" aria-label={t('dslZoomIn')} onClick={() => { graphRef.current?.zoom(0.15) }}>+</Button>
      <Button size="sm" onClick={() => { fit(graphRef.current) }}>{t('dslFit')}</Button>
      <Button size="sm" onClick={() => { graphRef.current?.zoomTo(1); graphRef.current?.centerContent() }}>1:1</Button>
    </nav>
    {failure && <p role="alert">{failure}</p>}
    {selected && <aside className="modeling-dsl-detail">
      <header><strong>{selected.elementType} · {selected.elementName}</strong>
        <Button size="sm" aria-label={t('close')} onClick={() => { select(null) }}>×</Button>
      </header>
      <pre>{selected.summary}</pre>
      <Button size="sm" variant="outline" onClick={quote}>{t('dslQuote')}</Button>
    </aside>}
  </section>
}
