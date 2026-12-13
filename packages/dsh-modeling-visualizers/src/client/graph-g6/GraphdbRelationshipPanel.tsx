/** Workbench-only graph gate. Never mounts a query owner without a confirmed upload. */
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { GraphdbSyncRecord } from '@modeling/dsh-modeling-protocol'
import { useState } from 'react'
import { AntvG6GraphCanvas } from './AntvG6GraphCanvas.tsx'
import { G6PropertiesPanel } from './G6PropertiesPanel.tsx'
import { G6StatusBar } from './G6StatusBar.tsx'
import { G6Toolbar } from './G6Toolbar.tsx'
import { AlertTriangleIcon, GraphEmptyIcon } from './GraphIcons.tsx'
import type { Labels, Origin } from './graph-model.ts'
import type { GraphdbRelationshipPanelProps } from './types.ts'
import { uploadKey, useGraphdbRelationshipGraph } from './use-graphdb-relationship-graph.ts'

type UploadedGraphProps = GraphdbRelationshipPanelProps & { readonly record: GraphdbSyncRecord }

function UploadedGraph(props: UploadedGraphProps) {
  const { t, record, syncStatus, graphdbConfig, initialRoot, onPrepareUpload } = props
  const { graph, busy, failed, focus, selected, select, locate, load } = useGraphdbRelationshipGraph(props, uploadKey(record))
  const [depth, setDepth] = useState(1)
  const [origin, setOrigin] = useState<Origin>('all')
  const [labels, setLabels] = useState<Labels>('auto')
  const [search, setSearch] = useState(initialRoot ?? '')
  const [counts, setCounts] = useState<readonly [number, number]>([0, 0])
  const [fit, setFit] = useState(0)
  const element = graph?.nodes.find(node => node.id === selected) ?? graph?.edges.find(edge => edge.id === selected)
  const targetChanged = syncStatus.driftReasons?.includes('destination')
    ?? (graphdbConfig.repoUrl !== record.repoUrl || graphdbConfig.repoId !== record.repoId)
  const localChanged = syncStatus.driftReasons?.includes('local-model') ?? !targetChanged
  function refresh() {
    load({ root: search.trim(), depth, origin: 'all', expand: false })
  }
  function find() {
    const term = search.trim()
    const node = graph?.nodes.find(({ id, data }) => id === term || data.identifier === term || data.name === term)
    if (term && node) locate(node.id)
    else refresh()
  }
  return <section className="modeling-g6">
    {syncStatus.status === 'stale' && <div className="modeling-g6-warning" role="alert">
      <div className="modeling-g6-warning-lead">
        <AlertTriangleIcon size={15} className="modeling-g6-warning-icon" />
        <div className="modeling-g6-warning-body">
          {localChanged && <strong>{t('graphLocalDrift')}</strong>}
          {targetChanged && <strong>{t('graphTargetDrift')} {graphdbConfig.repoUrl} / {graphdbConfig.repoId}</strong>}
          <p className="modeling-g6-warning-meta">
            {t('graphPrevious')} {record.repoUrl} / {record.repoId} · {new Date(record.syncedAt).toLocaleString()} · {record.snapshotId}
          </p>
        </div>
      </div>
      <Button size="sm" variant="outline" onClick={onPrepareUpload}>{t('graphResync')}</Button>
    </div>}
    <G6Toolbar {...{ t, record, depth, setDepth, origin, labels, setLabels, search, setSearch, refresh }}
      setOrigin={(value) => {
        setOrigin(value)
        if (element?.type === 'line' && value !== 'all' && value !== element.data.origin) select(null)
      }} locate={find} fit={() => { setFit(value => value + 1) }} />
    <div className="modeling-g6-body">
      {graph && graph.nodes.length > 0 && <AntvG6GraphCanvas {...{ t, graph, labels, origin, selected, focus, fit, select }}
        signal={props.signal} expanding={busy?.expand ? busy.root : null} inferenceBadge={t('graphInferenceBadge')}
        count={(nodes, edges) => { setCounts([nodes, edges]) }}
        expand={(root) => { load({ root, depth, origin, expand: true }) }} />}
      {busy && <div className="modeling-g6-message" data-tone="loading" role="status">
        <span className="modeling-g6-pulse" aria-hidden="true" />
        <span>{t('graphLoading')}</span>
      </div>}
      {failed && <div className="modeling-g6-message" data-tone="alert" role="alert">
        <AlertTriangleIcon size={14} />
        <span>{t('graphLoadError')}</span>
        <Button size="sm" variant="outline" onClick={() => { load(failed) }}>{t('dslRetry')}</Button>
      </div>}
      {!busy && !failed && graph?.nodes.length === 0 && <div className="modeling-g6-message" data-tone="empty">{t('graphEmpty')}</div>}
      {graph && element && <G6PropertiesPanel {...props} nodes={graph.nodes} element={element}
        locate={locate} close={() => { select(null) }} />}
    </div>
    {graph && <G6StatusBar {...{ graph, record, t, counts }} />}
  </section>
}

/** @param props - confirmed SSE state and session navigation. @returns upload guidance or a scoped graph. */
export function GraphdbRelationshipPanel(props: GraphdbRelationshipPanelProps) {
  const { t, syncStatus, projectId } = props
  const record = syncStatus.syncRecord
  if (syncStatus.status === 'never-synced' || !record) return <section className="modeling-g6 modeling-g6-empty">
    <div className="modeling-g6-empty-card">
      <span className="modeling-g6-empty-emblem" aria-hidden="true">
        <GraphEmptyIcon size={26} />
      </span>
      <h3>{t('graphUploadTitle')}</h3>
      <p>{t('graphUploadHint')}</p>
      <div className="modeling-g6-actions">
        <Button size="sm" variant="primary" onClick={props.onPrepareUpload}>{t('graphUpload')}</Button>
        <Button size="sm" variant="outline" onClick={props.onOpenSettings}>{t('graphSettings')}</Button>
      </div>
    </div>
  </section>
  const key = JSON.stringify([projectId, props.sessionId, uploadKey(record), props.initialRoot])
  return <UploadedGraph key={key} {...props} record={record} />
}
