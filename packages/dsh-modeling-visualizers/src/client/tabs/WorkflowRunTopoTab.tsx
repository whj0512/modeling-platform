/** Projects a pinned workflow execution graph and its live checkpoint into the native right sidebar. */
// Adds the global useResource hook to Harness runtime slot props.
import type {} from '@deepseek-ai/dsh-client-resources/client'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { ModelingResourcePayload, WorkflowDefinition, WorkflowId, WorkflowNode, WorkflowReference, WorkflowRunCheckpoint } from '@modeling/dsh-modeling-protocol'
import type { ModelingClientTransport } from '@modeling/dsh-modeling-ui/client/transport'
import { useEffect, useMemo, useState } from 'react'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface ResourceProtocolMap {
    /** Shared workflow and workspace snapshots. */
    modeling: ModelingResourcePayload
  }
}

type StudioLocale = PropsLocale<'modelingFiles'>['t']
const statusLabel = (status: WorkflowRunCheckpoint['status']) => `topo-${status}` as const
type Location = { readonly workflowId: WorkflowId; readonly version: string; readonly path: string; readonly label: string }

function TopoGraphIcon() {
  return <svg aria-hidden="true" width={15} height={15} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" className="modeling-run-topo-icon">
    <rect x="3" y="4" width="6" height="5" rx="1.2" />
    <rect x="15" y="4" width="6" height="5" rx="1.2" />
    <rect x="15" y="15" width="6" height="5" rx="1.2" />
    <path d="M9 6.5h6" />
    <path d="M12 6.5V17.5h3" />
  </svg>
}

function TopoChevronIcon() {
  return <svg aria-hidden="true" width={12} height={12} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" className="modeling-run-topo-sep">
    <path d="m9 6 6 6-6 6" />
  </svg>
}

function TopoAlertIcon() {
  return <svg aria-hidden="true" width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round">
    <path d="M10.3 4.3 2.7 17.5a2 2 0 0 0 1.7 3h15.2a2 2 0 0 0 1.7-3L13.7 4.3a2 2 0 0 0-3.4 0Z" />
    <path d="M12 9.5v4" />
    <path d="M12 17h.01" />
  </svg>
}
type WorkflowRunTopoTabProps = Pick<PropsRuntime<'sidebar.right.pane.tab'>, 'useResource'> & PropsLocale<'modelingFiles'> & {
  readonly transport: ModelingClientTransport
  readonly useTabInfo: () => { readonly tab: { readonly contentId: string; readonly signal: AbortSignal } }
}

function frozenChild(run: WorkflowRunCheckpoint, ref: WorkflowReference): string | undefined {
  return ref.kind === 'pinned' ? ref.version : run.resolvedVersions?.[ref.workflowId + '@follow-latest']
}

function order(graph: WorkflowDefinition) {
  const owned = new Set(graph.nodes.flatMap(node => node.kind === 'foreach' || node.kind === 'loop' ? [node.bodyNodeId] : []))
  const levels = new Map<string, number>()
  const active = new Set<string>()
  function depth(id: string): number {
    const known = levels.get(id)
    if (known !== undefined) return known
    if (active.has(id)) return 0
    active.add(id)
    const level = Math.max(0, ...graph.edges.filter(edge => edge.toNodeId === id).map(edge => depth(edge.fromNodeId) + 1))
    active.delete(id)
    levels.set(id, level)
    return level
  }
  return graph.nodes.filter(node => !owned.has(node.nodeId)).toSorted((a, b) => depth(a.nodeId) - depth(b.nodeId))
}

function LiveGraph({ run, transport, signal, t }: {
  readonly run: WorkflowRunCheckpoint
  readonly transport: ModelingClientTransport
  readonly signal: AbortSignal
  readonly t: StudioLocale
}) {
  const [trail, setTrail] = useState<readonly Location[]>([])
  const location = trail.at(-1)
  const workflowId = location?.workflowId ?? run.workflowId
  const version = location?.version ?? run.workflowVersion
  const path = location?.path ?? run.workflowId
  const [loaded, setLoaded] = useState<WorkflowDefinition>()
  const [failure, setFailure] = useState('')
  useEffect(() => {
    const control = new AbortController()
    const lifetime = AbortSignal.any([signal, control.signal])
    setFailure('')
    void transport.call('modeling.workflows.getVersion', { workflowId, version }, lifetime).then((result) => {
      if (lifetime.aborted) return
      if (result.ok) setLoaded(result.value)
      else setFailure(result.error.message)
    }).catch((error: unknown) => {
      if (!lifetime.aborted) setFailure(error instanceof Error ? error.message : t('error'))
    })
    return () => { control.abort() }
  }, [signal, t, transport, version, workflowId])
  const graph = loaded?.workflowId === workflowId && loaded.version === version ? loaded : undefined
  const nodes = useMemo(() => graph === undefined ? [] : order(graph), [graph])
  const open = (node: Extract<WorkflowNode, { kind: 'subworkflow' }>, stagePath: string, label: string) => {
    const target = node.reference
    const frozen = frozenChild(run, target)
    if (frozen === undefined) return
    setTrail(current => [...current, { workflowId: target.workflowId, version: frozen,
      path: stagePath + '/' + target.workflowId, label: label + ' · ' + frozen }])
  }

  return <section className="modeling-run-topo">
    <header className="modeling-run-topo-head">
      <div className="modeling-run-topo-title">
        <TopoGraphIcon />
        <h2>{t('topoTitle')}</h2>
      </div>
      <span className="modeling-run-topo-badge" data-status={run.status} role="status">
        {run.status === 'running' && <span className="modeling-run-topo-pulse" aria-hidden="true" />}
        <span>{t(statusLabel(run.status))}</span>
      </span>
    </header>
    <nav className="modeling-run-topo-nav" aria-label={t('topoTitle')}>
      <button type="button" aria-current={trail.length === 0 ? 'page' : undefined} onClick={() => { setTrail([]) }}>
        {run.workflowName ?? run.workflowId} · {run.workflowVersion}
      </button>
      {trail.map((entry, index) => <span className="modeling-run-topo-crumb" key={entry.path}>
        <TopoChevronIcon />
        <button type="button" aria-current={index === trail.length - 1 ? 'page' : undefined}
          onClick={() => { setTrail(trail.slice(0, index + 1)) }}>{entry.label}</button>
      </span>)}
    </nav>
    {failure !== '' && <p className="modeling-run-topo-alert" role="alert"><TopoAlertIcon /><span>{failure}</span></p>}
    {graph === undefined && failure === '' && <p className="modeling-run-topo-status" role="status">
      <span className="modeling-run-topo-pulse" aria-hidden="true" />
      <span>{t('topoLoading')}</span>
    </p>}
    {graph === undefined && failure !== '' && <ul className="modeling-run-topo-fallback">
      {Object.entries(run.stages).filter(([id]) => id.startsWith(path + '/')).map(([id, stage]) =>
        <li key={id} data-status={stage.status}>
          <span className="modeling-run-topo-dot" aria-hidden="true" />
          <span>{id} · {t(statusLabel(stage.status))}</span>
        </li>)}
    </ul>}
    {graph !== undefined && <ol className="modeling-run-topo-nodes">{nodes.map((node) => {
      const stagePath = path + '/' + node.nodeId
      const stage = run.stages[stagePath]
      const status = stage?.status ?? 'pending'
      const body = node.kind === 'foreach' ? graph.nodes.find(candidate => candidate.nodeId === node.bodyNodeId) : undefined
      const incoming = graph.edges.filter(edge => edge.toNodeId === node.nodeId)
      const parents = incoming.map(edge => graph.nodes.find(item => item.nodeId === edge.fromNodeId)?.label ?? edge.fromNodeId)
      return <li className="modeling-run-topo-node" key={node.nodeId} data-status={status} data-kind={node.kind}>
        <div className="modeling-run-topo-node-head">
          <span className="modeling-run-topo-node-title">
            <span className="modeling-run-topo-dot" aria-hidden="true" />
            {node.kind === 'subworkflow' && frozenChild(run, node.reference) !== undefined
              ? <button type="button" className="modeling-run-topo-drill" onClick={() => { open(node, stagePath, node.label) }}>
                {node.label} →
              </button>
              : <strong>{node.label}</strong>}
          </span>
          <small className="modeling-run-topo-pill" data-status={status}>{t(statusLabel(status))}</small>
        </div>
        {parents.length > 0 && <p className="modeling-run-topo-parents">{'← ' + parents.join(' · ')}</p>}
        {stage?.batchItems !== undefined && <ul className="modeling-run-topo-batch">{Object.entries(stage.batchItems).map(([item, progress]) =>
          <li key={item} data-status={progress.status}>
            <span className="modeling-run-topo-batch-item">
              <span className="modeling-run-topo-dot" aria-hidden="true" />
              <span>{item}</span>
            </span>
            <small className="modeling-run-topo-batch-meta">{t(statusLabel(progress.status))} · {progress.attempts}</small>
            {body?.kind === 'subworkflow' && frozenChild(run, body.reference) !== undefined && <button type="button"
              className="modeling-run-topo-drill"
              onClick={() => {
                open(body, stagePath + '/[' + encodeURIComponent(item) + ']/' + body.nodeId, item + ' / ' + body.label)
              }}>
              {body.label} →</button>}
          </li>)}</ul>}
      </li>
    })}</ol>}
  </section>
}

/** @param props - native sidebar resource hooks and transport. @returns live run navigation and stage topology. */
export function WorkflowRunTopoTab({ useTabInfo, useResource, transport, t }: WorkflowRunTopoTabProps) {
  const { tab } = useTabInfo()
  const resource = useResource<'modeling'>(tab.contentId)
  if (!resource.value || !('runId' in resource.value)) return <section className="modeling-run-topo">
    <header className="modeling-run-topo-head">
      <div className="modeling-run-topo-title">
        <TopoGraphIcon />
        <h2>{t('topoTitle')}</h2>
      </div>
    </header>
    <p className="modeling-run-topo-status" role="status">
      {resource.status !== 'failed' && resource.status !== 'none' && <span className="modeling-run-topo-pulse" aria-hidden="true" />}
      <span>{t(resource.status === 'failed' || resource.status === 'none' ? 'topoUnavailable' : 'topoLoading')}</span>
    </p>
  </section>
  return <>
    {resource.status === 'failed' && <p className="modeling-run-topo-disconnected" role="alert">
      <TopoAlertIcon />
      <span>{t('topoDisconnected')}</span>
    </p>}
    <LiveGraph key={resource.value.runId} run={resource.value} transport={transport} signal={tab.signal} t={t} />
  </>
}

/** @param props - native title slot and locale. @returns the tracked run name when available. */
export function WorkflowRunTopoTitle({ useTabInfo, useResource, t }: Omit<WorkflowRunTopoTabProps, 'transport'>) {
  const { tab } = useTabInfo()
  const resource = useResource<'modeling'>(tab.contentId)
  return <>{resource.value && 'runId' in resource.value ? resource.value.workflowName : t('topoTitle')}</>
}
