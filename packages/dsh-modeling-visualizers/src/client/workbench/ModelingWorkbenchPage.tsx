/** Main workspace panel. The graph is mounted only on an explicit view switch. */
import { useEffect, useState, useSyncExternalStore } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { buildModelingResourceUri } from '@modeling/dsh-modeling-protocol'
import type { ProjectId } from '@modeling/dsh-modeling-protocol'
import type { ModelingClientTransport } from '@modeling/dsh-modeling-ui/client/transport'
import { WorkbenchGraph } from '../graph-g6/WorkbenchGraph.tsx'
import { SelectionQuoteBridge, selectionText } from '../extensions/SelectionQuoteBridge.ts'
import { AlertTriangleIcon, ArrowLeftIcon, ChecklistIcon, ChevronIcon, CloseIcon, GraphLocateIcon } from './WorkbenchIcons.tsx'
import { WorkbenchIcon } from './WorkbenchLauncherEntries.tsx'
import { WorkspaceRequirementsPane } from './WorkspaceRequirementsPane.tsx'
import { locateRequirement, relationshipDraft } from './workbench-store.ts'
import type { WorkbenchSelection, WorkbenchStore, WorkbenchTarget } from './workbench-store.ts'

type ModelingWorkbenchPageProps = PropsRuntime<'main'> & PropsLocale<'modelingFiles'> & {
  readonly transport: ModelingClientTransport
  readonly signal: AbortSignal
  readonly navigation: WorkbenchStore
  readonly services: Pick<Context, 'layout' | 'uiWorkspace' | 'modelingSessionUi' | 'sidebarRight'>
}

/** @param props - root hooks, launch target and authenticated client. @returns scoped workbench. */
export function ModelingWorkbenchPage(props: ModelingWorkbenchPageProps) {
  const { navigation, services, useWorkspaces, useSessions, t } = props
  const target = useSyncExternalStore(navigation.subscribe, navigation.get)
  const items = useWorkspaces(s => s.items)
  const active = useSessions(s => Object.values(s.byId).find(row => row.retainedBy.mainView))
  const [picked, pick] = useState('')
  const workspace = items.find(item => item.path === (target?.root ?? picked))
    ?? items.find(item => active && item.sessionIds.includes(active.id))
    ?? items.toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0]
  const root = target?.root ?? workspace?.path ?? active?.cwd
  const sessionId = target?.sessionId ?? (active && (active.cwd === root || workspace?.sessionIds.includes(active.id))
    ? active.id : workspace?.sessionIds[0])
  const [resolved, setResolved] = useState<{ root: string; id?: ProjectId; error?: string }>()
  const { transport, signal } = props
  useEffect(() => {
    if (!root) return
    const controller = new AbortController()
    const combined = AbortSignal.any([signal, controller.signal])
    void transport.call('modeling.projects.resolveByWorkspace', { workspaceRoot: root }, combined).then((result) => {
      if (!combined.aborted) setResolved(result.ok ? { root, id: result.value.projectId } : { root, error: result.error.message })
    }).catch((cause: unknown) => { if (!combined.aborted) setResolved({ root, error: String(cause) }) })
    return () => { controller.abort() }
  }, [root, transport, signal])
  return <main className="modeling-wb">
    <header className="modeling-wb-header">
      <div className="modeling-wb-brand">
        <span className="modeling-wb-brand-icon" aria-hidden="true"><WorkbenchIcon /></span>
        <h2>{t('wbTitle')}</h2>
      </div>
      <select aria-label={t('wbWorkspace')} title={root} value={root ?? ''} onChange={(e) => { pick(e.target.value); navigation.set(null) }}>
        {root && !items.some(item => item.path === root) && <option>{root}</option>}
        {items.map(item => <option key={item.workspaceId} value={item.path}>{item.path}</option>)}
      </select>
      <Button size="sm" variant="outline" onClick={() => {
        if (sessionId) services.uiWorkspace.openSession(sessionId)
        else services.layout.selectPanel(null)
      }}>
        <ArrowLeftIcon size={13} />
        <span>{t('wbBack')}</span>
      </Button>
    </header>
    {!root ? <div className="modeling-wb-state"><p className="modeling-wb-state-card">{t('wbNoWorkspace')}</p></div>
      : resolved?.root !== root ? <div className="modeling-wb-state">
        <p className="modeling-wb-state-card" role="status">
          <span className="modeling-wb-pulse" aria-hidden="true" />
          <span>{t('wbLoading')}</span>
        </p>
      </div>
        : !resolved.id ? <div className="modeling-wb-state">
          <p className="modeling-wb-state-card" data-tone="alert" role="alert">
            <AlertTriangleIcon size={15} />
            <span>{resolved.error}</span>
          </p>
        </div>
          : <ProjectView key={JSON.stringify([resolved.id, sessionId, target?.path])} {...props} projectId={resolved.id}
            root={root} target={target} owner={sessionId} />}
  </main>
}

function ProjectView(props: ModelingWorkbenchPageProps & {
  readonly root: string
  readonly projectId: ProjectId
  readonly target: WorkbenchTarget | null
  readonly owner: WorkbenchTarget['sessionId'] | undefined
}) {
  const { services, projectId, useResource, owner, t, transport, signal } = props
  const [view, switchView] = useState<'requirements' | 'graph'>('requirements')
  const [selection, select] = useState<WorkbenchSelection>()
  const [graphRoot, locate] = useState('')
  const [settings, showSettings] = useState(false)
  const [warning, warn] = useState('')
  const resource = useResource<'modeling'>(buildModelingResourceUri({ kind: 'workbench', projectId }))
  const data = resource.value
  if (!data || !('summary' in data) || data.projectId !== projectId) {
    return resource.status === 'failed'
      ? <div className="modeling-wb-state">
        <p className="modeling-wb-state-card" data-tone="alert" role="alert">
          <AlertTriangleIcon size={15} />
          <span>{resource.failure?.message}</span>
        </p>
      </div>
      : <div className="modeling-wb-state">
        <p className="modeling-wb-state-card" role="status">
          <span className="modeling-wb-pulse" aria-hidden="true" />
          <span>{t('wbLoading')}</span>
        </p>
      </div>
  }
  const { summary, graphdbSyncStatus } = data
  const bridge = owner ? new SelectionQuoteBridge(services, owner) : undefined
  const open = (uri: string, line?: number) => {
    if (!owner) { warn(t('wbNoSession')); return }
    services.uiWorkspace.openSession(owner)
    services.sidebarRight.openResource(uri, { preferNewPane: true, ...(line ? { params: { line } } : {}) })
  }
  const path = props.target?.path
  const linked = path && data.features.find(f => f.dslFiles.some(file => file.relPath === path))
  const coverage = summary.requirementCount ? String(Math.round(100 * summary.coveredCount / summary.requirementCount)) + '%' : '—'
  function graph(root: string) {
    warn('')
    locate(root)
    switchView('graph')
  }
  return <>
    <div className="modeling-wb-metrics">
      <span className="modeling-wb-metric">{t('wbFeatures')} <b>{summary.featureCount}</b></span>
      <span className="modeling-wb-metric">{t('wbRequirements')} <b>{summary.requirementCount}</b></span>
      <span className="modeling-wb-metric">{t('wbCoverage')} <b>{coverage}</b></span>
      <span className="modeling-wb-metric">{t('wbAllFiles')} <b>{summary.dslFileCount}</b></span>
      <span className="modeling-wb-metric" data-sync={graphdbSyncStatus.status}>
        <span className="modeling-wb-sync-dot" aria-hidden="true" />
        <span>GraphDB · {t(graphdbSyncStatus.status)}</span>
      </span>
    </div>
    <nav className="modeling-wb-tabs">
      <button type="button" aria-pressed={view === 'requirements'} onClick={() => { switchView('requirements'); warn('') }}>
        <ChecklistIcon size={14} />
        <span>{t('wbView')}</span>
      </button>
      <button type="button" aria-pressed={view === 'graph'} onClick={() => { graph('') }}>
        <GraphLocateIcon size={14} />
        <span>{t('graphTitle')}</span>
      </button>
    </nav>
    {resource.status === 'failed' && <p className="modeling-wb-alert" role="alert">
      <AlertTriangleIcon size={14} />
      <span>{resource.failure?.message}</span>
    </p>}
    {data.warnings.length > 0 && <details className="modeling-wb-warnings">
      <summary>
        <ChevronIcon size={12} className="modeling-wb-chevron" />
        <AlertTriangleIcon size={13} />
        <span>{t('wbWarnings')} · {data.warnings.length}</span>
      </summary>
      <div className="modeling-wb-warnings-body">{data.warnings.join(' · ')}</div>
    </details>}
    {(!owner || warning) && <p className="modeling-wb-notice" role="status">{warning || t('wbNoSession')}</p>}
    {settings && <div className="modeling-wb-settings">
      <div className="modeling-wb-settings-head">
        <Button size="sm" variant="outline" onClick={() => { showSettings(false) }}>
          <CloseIcon size={13} />
          <span>{t('close')}</span>
        </Button>
      </div>
      <div className="modeling-wb-settings-body">
        {services.modelingSessionUi.settings(props.root)}
      </div>
    </div>}
    {view === 'requirements' ? <WorkspaceRequirementsPane {...{ data, t, transport, signal, bridge, select, graph, open }}
      selection={selection ?? (linked && path ? { dir: linked.featureDir, path } : undefined)} sessionId={owner ?? projectId} />
      : <div className="modeling-wb-graph"><WorkbenchGraph {...{ t, projectId, transport, signal, useResource }}
        sessionId={owner ?? projectId} {...(graphRoot ? { initialRoot: graphRoot } : {})}
        onOpenSettings={() => { showSettings(true) }} onPrepareUpload={() => bridge?.prefill('wf-3', {})}
        openResource={open} onQuoteElement={item => bridge?.quote(selectionText(item))}
        onTriggerAction={(_item, source) => {
          const draft = relationshipDraft(data.features, graphdbSyncStatus, source)
          bridge?.prefill(draft.template, draft.slots)
        }}
        onJumpToRequirement={(node) => {
          const found = locateRequirement(data.features, node)
          if (!found) { warn(t('wbNotFound')); return }
          warn('')
          select(found)
          switchView('requirements')
        }} /></div>}
  </>
}
