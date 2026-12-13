/** Main-panel workflow authoring and orchestration of typed catalog operations. */
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import { MODELING_ERROR_CODES, workflowDefinitionSchema } from '@modeling/dsh-modeling-protocol'
import type { ModelingRpcEndpoint, ModelingRpcRequest, ModelingRpcResult, PromptTemplateSpec, SkillTreeSnapshot, WorkflowDefinition,
  WorkflowDiagnostic, WorkflowEdge, WorkflowId, WorkflowNode, WorkflowRecord, WorkflowReference, WorkflowReleaseRequest } from '@modeling/dsh-modeling-protocol'
import { useEffect, useRef, useState } from 'react'

import { AlertIcon, ArrowLeftIcon, CheckCircleIcon, LayoutGridIcon, RefreshIcon, WorkflowIcon } from '../skills/SkillIcons.tsx'
import type { ModelingClientTransport } from '../transport/client.ts'
import { ComponentPalette } from './ComponentPalette.tsx'
import { DryRunReportPanel } from './DryRunReportPanel.tsx'
import {
  activeSkills, autoPositions, cloneDraft, contractChanged, createDraft, createNode, edgeCompatibility, edgeCycles, edgeId, emptyTree,
  nestingCycle, nodeContract, replaceNodes, resolveReference,
} from './graph.ts'
import type { PaletteItem, Point, Versions } from './graph.ts'
import { NodeInspectorDrawer } from './NodeInspectorDrawer.tsx'
import { PublishTemplateWizard } from './PublishTemplateWizard.tsx'
import { SubWorkflowBreadcrumb } from './SubWorkflowBreadcrumb.tsx'
import { WorkflowCanvas } from './WorkflowCanvas.tsx'
import { WorkflowCatalogList } from './WorkflowCatalogList.tsx'

interface WorkflowStudioPageProps extends PropsLocale<'modeling'> {
  readonly transport: ModelingClientTransport
  readonly pluginSignal: AbortSignal
}
type StudioData = { readonly records: readonly WorkflowRecord[]; readonly versions: Versions; readonly evaluators: readonly string[] }
type OpenedChild = { readonly graph: WorkflowDefinition; readonly label: string }
type Retirement = { readonly record: WorkflowRecord; readonly mode: 'archive' | 'delete'; readonly refs: readonly WorkflowRecord[] }
type Value<Name extends ModelingRpcEndpoint> = Extract<ModelingRpcResult<Name>, { ok: true }>['value']

async function request<Name extends ModelingRpcEndpoint>(
  transport: ModelingClientTransport, signal: AbortSignal, name: Name, input: ModelingRpcRequest<Name>,
): Promise<Value<Name>> {
  const result = await transport.call(name, input, signal)
  if (!result.ok) throw new Error(result.error.message)
  return result.value
}

async function loadStudio(transport: ModelingClientTransport, signal: AbortSignal): Promise<StudioData> {
  const recordsTask = request(transport, signal, 'modeling.workflows.list', {})
  const [versions, evaluators, records] = await Promise.all([
    recordsTask.then(records => Promise.all(records.map(item => request(transport, signal, 'modeling.workflows.listVersions', { workflowId: item.workflowId })))),
    request(transport, signal, 'modeling.workflows.listEvaluators', {}),
    recordsTask,
  ])
  return { records, evaluators, versions: new Map(versions.flat().map(version => [version.workflowId + '@' + version.version, version])) }
}

function asDraft(graph: WorkflowDefinition): WorkflowDefinition {
  const { releaseNotes: _notes, ...copy } = graph
  return { ...copy, status: 'draft', version: graph.status === 'draft' ? graph.version : 'draft' }
}

function defaultEdge(from: WorkflowNode, to: string): WorkflowEdge {
  const edge = { fromNodeId: from.nodeId, toNodeId: to }
  if (from.kind === 'hitl') return { ...edge, condition: 'approve' }
  if (from.kind === 'gate' || from.kind === 'loop') return { ...edge, condition: 'pass' }
  return edge
}

function bodyOwner(graph: WorkflowDefinition, id: string) {
  return graph.nodes.find(node => (node.kind === 'foreach' || node.kind === 'loop') && node.bodyNodeId === id)
}

/** @param props - typed transport, translations and plugin lifetime. @returns workflow catalog or graph editor. */
export function WorkflowStudioPage({ transport, pluginSignal, t }: WorkflowStudioPageProps) {
  const [data, setData] = useState<StudioData>()
  const [tree, setTree] = useState<SkillTreeSnapshot>(emptyTree)
  const [root, setRoot] = useState<WorkflowDefinition>()
  const [trail, setTrail] = useState<readonly OpenedChild[]>([])
  const [nodeId, setNodeId] = useState<string>()
  const [selectedEdge, setSelectedEdge] = useState<string>()
  const [report, setReport] = useState<readonly WorkflowDiagnostic[]>()
  const [preview, setPreview] = useState<PromptTemplateSpec>()
  const [retirement, setRetirement] = useState<Retirement>()
  const [busy, setBusy] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [message, setMessage] = useState<string>()
  const [error, setError] = useState<string>()
  const [layout, setLayout] = useState(0)
  const controller = useRef<AbortController>()
  useEffect(() => {
    const local = new AbortController()
    controller.current = local
    const signal = AbortSignal.any([pluginSignal, local.signal])
    const refresh = () => {
      void loadStudio(transport, signal).then((value) => { if (!signal.aborted) setData(value) }).catch((failure: unknown) => {
        if (!signal.aborted) setError(failure instanceof Error ? failure.message : undefined)
      })
    }
    refresh()
    void request(transport, signal, 'modeling.skills.getTreeSnapshot', {}).then((value) => {
      if (!signal.aborted) setTree(value)
    }).catch((failure: unknown) => { if (!signal.aborted) setError(failure instanceof Error ? failure.message : undefined) })
    void transport.subscribeSse('/api/modeling/stream/skills', (frame) => { if (frame.ok && !signal.aborted) setTree(frame.value) }, { signal })
      .catch((failure: unknown) => { if (!signal.aborted) setError(failure instanceof Error ? failure.message : undefined) })
    window.addEventListener('focus', refresh)
    return () => { local.abort(); controller.current = undefined; window.removeEventListener('focus', refresh) }
  }, [transport, pluginSignal])

  const graph = trail.at(-1)?.graph ?? root
  const editing = graph?.status === 'draft' && trail.length === 0
  const records = data?.records ?? []
  const versions: Versions = data?.versions ?? new Map<string, WorkflowDefinition>()
  const find = (reference: WorkflowReference) => resolveReference(records, versions, reference)
  const released = records.flatMap((record) => {
    if (record.latestPublishedVersion === undefined) return []
    const graph = versions.get(record.workflowId + '@' + record.latestPublishedVersion)
    return record.status === 'published' && graph?.status === 'published' ? [graph] : []
  })
  const skills = activeSkills(tree)
  const items: readonly PaletteItem[] = [
    { kind: 'foreach', label: t('studioForEach') }, { kind: 'gate', label: t('studioGate') },
    { kind: 'loop', label: t('studioLoop') }, { kind: 'hitl', label: t('studioHitl') }, { kind: 'merge', label: t('studioMerge') },
    ...released.filter(item => item.workflowId !== root?.workflowId).map(workflow => ({ kind: 'subworkflow', workflow }) as const),
    ...skills.map(skill => ({ kind: 'skill', skill }) as const),
  ]
  const hazards = new Map<WorkflowId, readonly WorkflowId[]>()
  if (root !== undefined) for (const definition of released) {
    const cycle = nestingCycle(definition, root.workflowId, find)
    if (cycle !== undefined) hazards.set(definition.workflowId, cycle)
  }

  const run = (job: (signal: AbortSignal) => Promise<void>) => {
    if (controller.current === undefined || busy) return
    const signal = AbortSignal.any([pluginSignal, controller.current.signal])
    setBusy(true)
    setError(undefined)
    setMessage(undefined)
    void job(signal).catch((failure: unknown) => {
      if (!signal.aborted) setError(failure instanceof Error ? failure.message : t('studioFailed'))
    }).finally(() => { if (!signal.aborted) setBusy(false) })
  }
  const reload = async (signal: AbortSignal) => {
    const value = await loadStudio(transport, signal)
    if (!signal.aborted) setData(value)
  }
  const select = (node?: string, edge?: string) => { setNodeId(node); setSelectedEdge(edge) }
  const open = (definition: WorkflowDefinition | undefined) => {
    setRoot(definition); setTrail([]); select(); setReport(undefined); setMessage(undefined); setError(undefined); setDirty(false)
  }
  const update = (mutate: (current: WorkflowDefinition) => WorkflowDefinition) => {
    if (busy) return
    setRoot(current => current === undefined ? undefined : mutate(current))
    setDirty(true)
    setReport(undefined)
    setMessage(undefined)
  }
  const applyPositions = (current: WorkflowDefinition, moving: Readonly<Record<string, Point>>) =>
    ({ ...current, positions: { ...autoPositions(current), ...current.positions, ...moving } })

  const add = (index: number, point?: Point, target?: string) => {
    const item = items[index]
    if (root === undefined || item === undefined || busy) return
    const node = createNode(item)
    const owner = root.nodes.find(entry => entry.nodeId === target)
    const inside = owner !== undefined && ((owner.kind === 'foreach' && (node.kind === 'subworkflow' || node.kind === 'skill'))
      || (owner.kind === 'loop' && node.kind === 'skill'))
    update((current) => {
      const nodes = inside ? current.nodes.map(entry =>
        entry.nodeId === owner.nodeId && (entry.kind === 'foreach' || entry.kind === 'loop') ? { ...entry, bodyNodeId: node.nodeId } : entry) : current.nodes
      const ownerPoint = inside ? current.positions?.[owner.nodeId] ?? autoPositions(current)[owner.nodeId] : undefined
      const position = ownerPoint === undefined ? point : { x: ownerPoint.x + 40, y: ownerPoint.y + 94 }
      const changed = replaceNodes(current, [...nodes, node])
      return position === undefined ? changed : applyPositions(changed, { [node.nodeId]: position })
    })
    select(node.nodeId)
  }

  const annotate = (current: WorkflowDefinition, edge: WorkflowEdge) => {
    if (edgeCycles(current, edge)) return { tone: 'conflict', bindings: edge.bindings ?? {} } as const
    const from = nodeContract(current, edge.fromNodeId, skills, find)
    const to = nodeContract(current, edge.toNodeId, skills, find)
    return edgeCompatibility(from, to, edge.bindings)
  }

  const connect = (from: string, to: string) => {
    if (graph === undefined || busy || bodyOwner(graph, from) !== undefined || bodyOwner(graph, to) !== undefined) return
    const node = graph.nodes.find(current => current.nodeId === from)
    if (node === undefined) return
    const candidate = defaultEdge(node, to)
    const id = edgeId(candidate)
    if (!graph.edges.some(edge => edgeId(edge) === id)) {
      const { bindings } = annotate(graph, candidate)
      update((current) => {
        const nodes = current.nodes.map(target => target.kind === 'merge' && target.nodeId === to && node.kind === 'foreach'
          ? { ...target, batchNodeId: from } : target)
        return replaceNodes({ ...current, edges: [...current.edges, { ...candidate, bindings }] }, nodes)
      })
    }
    select(undefined, id)
  }

  const remove = () => {
    update((current) => {
      if (nodeId === undefined) return { ...current, edges: current.edges.filter(edge => edgeId(edge) !== selectedEdge) }
      const { [nodeId]: _position, ...positions } = current.positions ?? {}
      const nodes = current.nodes.filter(node => node.nodeId !== nodeId).map((node) => {
        if ((node.kind === 'foreach' || node.kind === 'loop') && node.bodyNodeId === nodeId) return { ...node, bodyNodeId: 'unassigned' }
        if (node.kind === 'merge' && node.batchNodeId === nodeId) return { ...node, batchNodeId: 'unassigned' }
        return node
      })
      const edges = current.edges.filter(edge => edge.fromNodeId !== nodeId && edge.toNodeId !== nodeId)
      return replaceNodes({ ...current, positions, edges }, nodes)
    })
    select()
  }

  const onNode = (edited: WorkflowNode) => {
    update((current) => {
      const body = edited.kind === 'foreach' || edited.kind === 'loop' ? edited.bodyNodeId : undefined
      const edges = body === undefined ? current.edges : current.edges.filter(edge => edge.fromNodeId !== body && edge.toNodeId !== body)
      const next = replaceNodes({ ...current, edges }, current.nodes.map(node => node.nodeId === edited.nodeId ? edited : node))
      const old = current.nodes.find(node => node.nodeId === edited.nodeId)
      if (edited.kind !== 'subworkflow' || old?.kind !== 'subworkflow' || edited.reference === old.reference) return next
      const owner = bodyOwner(next, edited.nodeId)
      const impacted = new Set([edited.nodeId, owner?.nodeId])
      return { ...next, edges: edges.map((edge) => {
        if (!impacted.has(edge.fromNodeId) && !impacted.has(edge.toNodeId)) return edge
        const source = nodeContract(next, edge.fromNodeId, skills, find)
        const target = nodeContract(next, edge.toNodeId, skills, find)
        const inputs = new Set([...target.inputs.map(input => input.replace(/\?$/, '')), ...Object.keys(target.params)])
        const mappings = Object.fromEntries(Object.entries(edge.bindings ?? {}).filter(([input, output]) =>
          inputs.has(input) && source.outputs.includes(output)))
        const result = edgeCompatibility(source, target, mappings)
        return { ...edge, bindings: result.bindings }
      }) }
    })
  }

  const openChild = (node: WorkflowNode) => {
    if (node.kind !== 'subworkflow') return
    const child = find(node.reference)
    if (child === undefined || child.workflowId === root?.workflowId) return
    if (trail.some(value => value.graph.workflowId === child.workflowId)) return
    const owner = graph === undefined ? undefined : bodyOwner(graph, node.nodeId)
    setTrail(current => [...current, { graph: child, label: (owner === undefined ? '' : owner.label + ' / ') + child.label + ' · ' + child.version }])
    select()
  }

  const focus = (path: readonly string[]) => {
    if (root === undefined) return
    let current = root
    const entries: OpenedChild[] = []
    let node: WorkflowNode | undefined
    for (let index = 1; index < path.length; index += 2) {
      node = current.nodes.find(candidate => candidate.nodeId === path[index])
      if (node?.kind !== 'subworkflow' || index + 2 >= path.length) break
      const child = find(node.reference)
      if (child?.workflowId !== path[index + 1] || child === undefined) break
      entries.push({ graph: child, label: child.label + ' · ' + child.version })
      current = child
    }
    setTrail(entries)
    select(node?.nodeId)
  }

  const validate = (mode: 'check' | 'save' | 'publish') => {
    if (root === undefined) return
    const checked = workflowDefinitionSchema.safeParse(root)
    if (!checked.success) {
      const issues: WorkflowDiagnostic[] = checked.error.issues.map((issue) => {
        const node = issue.path[0] === 'nodes' && typeof issue.path[1] === 'number' ? root.nodes[issue.path[1]] : undefined
        return { severity: 'error', code: MODELING_ERROR_CODES.INVALID_WORKFLOW, message: issue.message,
          path: node === undefined ? [root.workflowId, ...issue.path.map(String)] : [root.workflowId, node.nodeId] }
      })
      setReport(issues)
      return
    }
    run(async (signal) => {
      const { issues } = await request(transport, signal, 'modeling.workflows.dryRun', checked.data)
      signal.throwIfAborted()
      setReport(issues)
      if (mode === 'check' || issues.some(issue => issue.severity === 'error')) return
      if (mode === 'publish') {
        const next = await request(transport, signal, 'modeling.workflows.previewTemplate', checked.data)
        signal.throwIfAborted()
        setPreview(next)
      } else {
        const stored = await request(transport, signal, 'modeling.workflows.saveDraft', checked.data)
        signal.throwIfAborted()
        setRoot(stored); setDirty(false); setMessage(t('studioSaved'))
        await reload(signal)
      }
    })
  }

  const publish = (release: WorkflowReleaseRequest) => {
    run(async (signal) => {
      const stored = await request(transport, signal, 'modeling.workflows.publishRelease', release)
      if (signal.aborted) return
      setPreview(undefined)
      open(stored)
      setMessage(t('studioPublishedOk'))
      await reload(signal)
    })
  }

  const selected = graph?.nodes.find(node => node.nodeId === nodeId)
  const edge = graph?.edges.find(value => edgeId(value) === selectedEdge)
  const errors = new Set<string>()
  const annotations = new Map<string, string>()
  if (graph !== undefined) for (const node of graph.nodes) {
    const level = trail.length * 2
    if (report?.some((issue) => {
      const location = issue.nodePath ?? issue.path
      return issue.severity === 'error' && location[level] === graph.workflowId && location[level + 1] === node.nodeId
    }) === true) errors.add(node.nodeId)
    if (node.kind !== 'subworkflow') continue
    const target = find(node.reference)
    if (hazards.has(node.reference.workflowId)) { annotations.set(node.nodeId, t('studioCycle')); errors.add(node.nodeId) }
    else if (contractChanged(node.reference, target?.exposedContract)) annotations.set(node.nodeId, t('studioUpgrade'))
    else if (target !== undefined) annotations.set(node.nodeId, target.workflowId + ' · ' + target.version)
  }
  const selectedChild = selected?.kind === 'subworkflow' ? selected.reference.workflowId : undefined
  const releases = [...versions.values()].filter(item => item.workflowId === selectedChild && item.status === 'published')
  const latest = selectedChild === undefined ? undefined : find({ kind: 'follow-latest', workflowId: selectedChild })

  return <main className="modeling-studio">
    <header className="modeling-studio-header">
      <div className="modeling-studio-header-title">
        <WorkflowIcon size={18} className="modeling-studio-header-icon" />
        <h1>{t('studio')}</h1>
      </div>
      <button type="button" disabled={busy} onClick={() => { run(reload) }}>
        <RefreshIcon size={14} />
        <span>{t('studioRefresh')}</span>
      </button>
    </header>
    <div className="modeling-studio-main">
      {error !== undefined && <p className="modeling-studio-alert" role="alert"><AlertIcon size={14} /><span>{error}</span></p>}
      {message !== undefined && <p className="modeling-studio-status" data-tone="safe" role="status">
        <CheckCircleIcon size={14} />
        <span>{message}</span>
      </p>}
      {root === undefined || graph === undefined ? data === undefined
        ? <p className="modeling-studio-status" role="status">
          <span className="modeling-status-dot" aria-hidden="true" />
          <span>{t('studioLoading')}</span>
        </p>
        : <WorkflowCatalogList records={records} versions={versions} busy={busy} t={t}
          onNew={() => { open(createDraft(t('studioNameNew'))) }} onOpen={open}
          onClone={(source) => { open(cloneDraft(source, source.label + ' · ' + t('studioClone'))) }}
          onRetire={(record, mode) => { run(async (signal) => {
            const refs = await request(transport, signal, 'modeling.workflows.getReferences', { workflowId: record.workflowId })
            if (!signal.aborted) setRetirement({ record, mode, refs })
          }) }} />
        : <>
          <div className="modeling-studio-toolbar">
            <div className="modeling-studio-toolbar-left">
              <button type="button" disabled={busy} onClick={() => { if (!dirty || window.confirm(t('studioLeave'))) open(undefined) }}>
                <ArrowLeftIcon size={14} />
                <span>{t('studioBack')}</span>
              </button>
              {editing ? <input aria-label={t('studioName')} value={root.label} disabled={busy} onChange={(event) => {
                const label = event.target.value; update(current => ({ ...current, label }))
              }} /> : <span className="modeling-studio-readonly-title">
                <strong>{root.label}</strong>
                <code className="modeling-code-pill">{root.version}</code>
              </span>}
            </div>
            <div className="modeling-studio-toolbar-right">
              {editing && <button type="button" disabled={busy} onClick={() => {
                update(current => ({ ...current, positions: autoPositions(current) })); setLayout(value => value + 1)
              }}><LayoutGridIcon size={14} /><span>{t('studioLayout')}</span></button>}
              {editing && <button type="button" disabled={busy} onClick={() => { validate('save') }}>{t('studioSave')}</button>}
              {trail.length === 0 && <button type="button" disabled={busy} onClick={() => { validate('check') }}>{t('studioValidate')}</button>}
              {editing && <button type="button" className="modeling-studio-primary" disabled={busy} onClick={() => { validate('publish') }}>
                {t('studioPublish')}
              </button>}
              {!editing && trail.length === 0 && root.status === 'published'
                && records.some(record => record.workflowId === root.workflowId && record.status === 'published') && <button
                type="button" disabled={busy} onClick={() => { open(asDraft(root)) }}>{t('studioDraftLabel')}</button>}
            </div>
          </div>
          <SubWorkflowBreadcrumb labels={[root.label, ...trail.map(item => item.label)]} t={t}
            onJump={(index) => { setTrail(current => current.slice(0, index)); select() }} />
          <div className={'modeling-studio-editor' + (editing ? '' : ' modeling-studio-editor-readonly')}>
            {editing && <ComponentPalette tree={tree} items={items} hazards={hazards} t={t}
              onAdd={(index) => { add(index, undefined, nodeId) }} />}
            <WorkflowCanvas key={`${graph.workflowId}@${graph.version}:${trail.length}:${layout}`} graph={graph} t={t}
              selectedNode={nodeId} selectedEdge={selectedEdge} annotations={annotations} errors={errors}
              onSelect={select} onOpen={openChild}
              classify={value => annotate(graph, value).tone}
              {...(editing && !busy ? { edit: {
                move: (id, position) => { update(current => applyPositions(current, { [id]: position })) },
                drop: add, connect,
              } } : {})} />
            {editing && <NodeInspectorDrawer key={nodeId ?? selectedEdge ?? 'workflow'} graph={graph} t={t} node={selected} edge={edge}
              releases={releases} latest={latest} evaluators={data?.evaluators ?? []} contract={id => nodeContract(graph, id, skills, find)}
              transport={transport} pluginSignal={pluginSignal}
              onNode={onNode} onEdge={(changed) => {
                const id = edgeId(changed)
                update(current => ({
                  ...current,
                  edges: edge === undefined || current.edges.some(item => item !== edge && edgeId(item) === id)
                    ? current.edges : current.edges.map(item => item === edge ? changed : item),
                }))
                select(undefined, id)
              }}
              onContract={(exposedContract) => { update(current => ({ ...current, exposedContract })) }}
              onConnect={connect} onRemove={remove} />}
          </div>
          {report !== undefined && <DryRunReportPanel issues={report} t={t} onClose={() => { setReport(undefined) }} onFocus={focus} />}
          {preview !== undefined && <PublishTemplateWizard definition={root} preview={preview} busy={busy} t={t}
            onCancel={() => { setPreview(undefined) }} onPublish={publish} />}
        </>}
    </div>
    {retirement !== undefined && <div className="modeling-studio-modal">
      <section role="dialog" aria-modal="true" aria-label={retirement.record.label}>
        <header className="modeling-studio-modal-head">
          <h2>{retirement.record.label}</h2>
        </header>
        <div className="modeling-studio-modal-body">
          {retirement.refs.length > 0 ? <>
            <h3 className="modeling-studio-alert"><AlertIcon size={14} /><span>{t('studioRefs')}</span></h3>
            <ul className="modeling-workflow-list">
              {retirement.refs.map(reference => <li className="modeling-workflow-item" key={reference.workflowId}>
                <WorkflowIcon size={13} />
                <span>{reference.label}</span>
              </li>)}
            </ul>
          </> : <p>{t(retirement.mode === 'archive' ? 'studioArchiveQuestion' : 'studioDeleteQuestion')}</p>}
        </div>
        <div className="modeling-studio-modal-footer">
          <button type="button" onClick={() => { setRetirement(undefined) }}>{t('studioCancel')}</button>
          <button type="button" className={retirement.mode === 'delete' ? 'modeling-studio-danger' : 'modeling-studio-primary'}
            disabled={busy || retirement.refs.length > 0} onClick={() => {
              run(async (signal) => {
                const name = retirement.mode === 'archive' ? 'modeling.workflows.archive' : 'modeling.workflows.delete'
                await request(transport, signal, name, { workflowId: retirement.record.workflowId })
                if (signal.aborted) return
                setRetirement(undefined)
                await reload(signal)
              })
            }}>{t(retirement.mode === 'archive' ? 'studioArchive' : 'studioDelete')}</button>
        </div>
      </section>
    </div>}
  </main>
}
