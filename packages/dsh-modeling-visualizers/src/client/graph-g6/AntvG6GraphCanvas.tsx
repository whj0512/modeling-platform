/** Lazy G6 mount with a DOM loading ring and an independent rendering retry boundary. */
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { useEffect, useRef, useState } from 'react'
import { AlertTriangleIcon } from './GraphIcons.tsx'
import type { GraphEvents, GraphView, mountGraph } from './graph-runtime.ts'
import type { Translate } from './types.ts'

type AntvG6GraphCanvasProps = GraphView & Omit<GraphEvents, 'error'> & {
  readonly t: Translate
  readonly signal: AbortSignal
}

/** @param props - graph snapshot and interaction callbacks. @returns the measured drawing surface. */
export function AntvG6GraphCanvas(props: AntvG6GraphCanvasProps) {
  const container = useRef<HTMLDivElement>(null)
  const ring = useRef<HTMLSpanElement>(null)
  const latest = useRef(props)
  const runtime = useRef<ReturnType<typeof mountGraph>>()
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    latest.current = props
    try {
      runtime.current?.update(props)
    } catch (_error) {
      setFailed(true)
    }
  }, [props])

  const { signal, t } = props
  useEffect(() => {
    const el = container.current
    const indicator = ring.current
    if (!el || !indicator || signal.aborted || failed) return
    let disposed = false
    const dispose = () => {
      disposed = true
      runtime.current?.destroy()
      runtime.current = undefined
      indicator.hidden = true
      signal.removeEventListener('abort', dispose)
    }
    signal.addEventListener('abort', dispose, { once: true })
    const report = () => { if (!disposed) setFailed(true) }
    void import('./graph-runtime.ts').then(({ mountGraph }) => {
      if (disposed) return
      runtime.current = mountGraph(el, indicator, {
        select: (id) => { latest.current.select(id) },
        expand: (id) => { latest.current.expand(id) },
        count: (nodes, edges) => { latest.current.count(nodes, edges) },
        error: report,
      })
      runtime.current.update(latest.current)
    }).catch(report)
    return dispose
  }, [signal, attempt, failed])
  return <>
    <div className="modeling-g6-canvas" ref={container} aria-label={t('graphTitle')} />
    <span className="modeling-g6-ring" hidden ref={ring} aria-label={t('graphLoading')} />
    {failed && <div className="modeling-g6-message" data-tone="alert" role="alert">
      <AlertTriangleIcon size={14} />
      <span>{t('graphRenderError')}</span>
      <Button size="sm" variant="outline" onClick={() => {
        setFailed(false)
        setAttempt(value => value + 1)
      }}>{t('dslRetry')}</Button>
    </div>}
  </>
}
