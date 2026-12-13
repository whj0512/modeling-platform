/** Snapshot provenance, viewport counts and type legend. */
import type { G6GraphResponse, GraphdbSyncRecord } from '@modeling/dsh-modeling-protocol'
import { useMemo } from 'react'
import { AlertTriangleIcon } from './GraphIcons.tsx'
import { palette, strokes } from './graph-model.ts'
import type { Translate } from './types.ts'

type G6StatusBarProps = {
  readonly t: Translate
  readonly record: GraphdbSyncRecord
  readonly graph: G6GraphResponse
  readonly counts: readonly [number, number]
}

/** @param props - loaded and drawn counts. @returns graph legend and source metadata. */
export function G6StatusBar({ graph, counts, record, t }: G6StatusBarProps) {
  const legend = useMemo(() => [...palette(graph.nodes)], [graph.nodes])
  return <footer className="modeling-g6-status">
    <div className="modeling-g6-legend">
      {legend.map(([type, fill]) => <span className="modeling-g6-legend-item" key={type}>
        <i style={{ background: fill }} />{type}
      </span>)}
      {legend.length > 0 && <span className="modeling-g6-legend-divider" aria-hidden="true" />}
      {(['explicit', 'inferred', 'both'] as const).map(origin => <span className="modeling-g6-legend-item" key={origin}>
        <b style={{ borderColor: strokes[origin], borderTopStyle: origin === 'inferred' ? 'dashed' : 'solid' }} />
        {t(origin)}
      </span>)}
    </div>
    <div className="modeling-g6-telemetry">
      <span className="modeling-g6-counts">
        {t('graphViewport')} · {t('graphNodes')} {counts[0]}/{graph.nodes.length} · {t('graphEdges')} {counts[1]}/{graph.edges.length}
      </span>
      {graph.meta.truncated && <strong className="modeling-g6-trunc-badge">
        <AlertTriangleIcon size={11} />
        <span>{t('graphTruncated')}</span>
      </strong>}
      {graph.meta.propertiesTruncated && <strong className="modeling-g6-trunc-badge">
        <AlertTriangleIcon size={11} />
        <span>{t('graphPropertiesTruncated')}</span>
      </strong>}
      <span className="modeling-g6-footer-source">{record.repoUrl} / {record.repoId} · {new Date(record.syncedAt).toLocaleString()}</span>
    </div>
  </footer>
}
