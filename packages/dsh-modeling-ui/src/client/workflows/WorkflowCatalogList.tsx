/** Catalog browsing, release comparison and visible dependency impact. */
import type { WorkflowDefinition, WorkflowId, WorkflowRecord } from '@modeling/dsh-modeling-protocol'
import { useState } from 'react'

import { AlertIcon, ChevronIcon, EmptyCatalogIcon, PlusIcon, SearchIcon, WorkflowIcon } from '../skills/SkillIcons.tsx'
import type { Locale } from '../workflow-copy.ts'
import { contractChanged, edgeId, resolveReference } from './graph.ts'
import type { Versions } from './graph.ts'
import { WorkflowCanvas } from './WorkflowCanvas.tsx'

interface WorkflowCatalogListProps {
  readonly records: readonly WorkflowRecord[]
  readonly versions: Versions
  readonly busy: boolean
  readonly t: Locale
  readonly onNew: () => void
  readonly onOpen: (graph: WorkflowDefinition) => void
  readonly onClone: (graph: WorkflowDefinition) => void
  readonly onRetire: (record: WorkflowRecord, mode: 'archive' | 'delete') => void
}

const states = { draft: 'studioDraft', published: 'studioPublished', archived: 'studioArchived' } as const
const stateTones = { draft: 'accent', published: 'safe', archived: undefined } as const
const empty = new Set<string>()
const noAction = () => {}
const neutralTone = () => 'compatible' as const

function graphChanges(before: WorkflowDefinition, after: WorkflowDefinition, t: Locale) {
  const left = new Map(before.nodes.map(node => [node.nodeId, node]))
  const right = new Map(after.nodes.map(node => [node.nodeId, node]))
  const beforeNotes = new Map<string, string>()
  const afterNotes = new Map<string, string>()
  for (const [id, node] of left) {
    if (!right.has(id)) beforeNotes.set(id, t('studioRemoved'))
    else if (JSON.stringify(node) !== JSON.stringify(right.get(id))) {
      beforeNotes.set(id, t('studioChanged'))
      afterNotes.set(id, t('studioChanged'))
    }
  }
  for (const id of right.keys()) if (!left.has(id)) afterNotes.set(id, t('studioAdded'))
  const edgeValues = (version: WorkflowDefinition) => Object.fromEntries(version.edges.map(edge => [edgeId(edge), edge]))
  const oldEdges = edgeValues(before)
  const newEdges = edgeValues(after)
  const edges = [...new Set([...Object.keys(oldEdges), ...Object.keys(newEdges)])]
    .filter(id => JSON.stringify(oldEdges[id]) !== JSON.stringify(newEdges[id]))
    .map((id) => {
      const edge = newEdges[id] ?? oldEdges[id]
      const nodes = newEdges[id] === undefined ? left : right
      const label = edge === undefined ? id : (nodes.get(edge.fromNodeId)?.label ?? edge.fromNodeId)
        + ' → ' + (nodes.get(edge.toNodeId)?.label ?? edge.toNodeId)
      return [id, t(oldEdges[id] === undefined ? 'studioAdded' : newEdges[id] === undefined ? 'studioRemoved' : 'studioChanged') + ' · ' + label] as const
    })
  const contract = JSON.stringify(before.exposedContract) !== JSON.stringify(after.exposedContract)
  return { beforeNotes, afterNotes, edges, contract }
}

/** @param props - catalog and available stored versions. @returns workflow directory. */
export function WorkflowCatalogList({ records, versions, busy, t, onNew, onOpen, onClone, onRetire }: WorkflowCatalogListProps) {
  const [filter, setFilter] = useState('')
  const [level, setLevel] = useState('')
  const [query, setQuery] = useState('')
  const [id, setId] = useState<WorkflowId>()
  const [revision, setRevision] = useState('')
  const [against, setAgainst] = useState('')
  const record = records.find(item => item.workflowId === id)
  const available = [...versions.values()].filter(item => item.workflowId === id)
  const current = available.find(item => item.version === revision)
    ?? available.find(item => item.version === (record?.latestDraftVersion ?? record?.latestPublishedVersion)) ?? available[0]
  const old = available.find(item => item.version === against)
  const diff = current === undefined || old === undefined ? undefined : graphChanges(old, current, t)
  const visible = records.filter((item) => {
    if (filter !== '' && item.status !== filter) return false
    const version = item.latestPublishedVersion ?? item.latestDraftVersion ?? 'draft'
    const composite = versions.get(item.workflowId + '@' + version)?.nodes.some(node => node.kind === 'subworkflow') === true
    if (level !== '' && composite !== (level === 'composite')) return false
    return [item.label, item.workflowId].some(value => value.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
  })
  return <div className="modeling-studio-catalog">
    <div className="modeling-studio-catalog-bar">
      <button type="button" className="modeling-studio-primary" disabled={busy} onClick={onNew}>
        <PlusIcon size={14} />
        <span>{t('studioNew')}</span>
      </button>
      <div className="modeling-search-field">
        <SearchIcon size={14} className="modeling-search-icon" />
        <input type="search" aria-label={t('studioName')} placeholder={t('studioName')} value={query}
          onChange={(event) => { setQuery(event.target.value) }} />
      </div>
      <select aria-label={t('studioAll')} value={filter} onChange={(event) => { setFilter(event.target.value) }}>
        <option value="">{t('studioAll')}</option>
        {Object.entries(states).map(([value, key]) => <option key={value} value={value}>{t(key)}</option>)}
      </select>
      <select aria-label={t('studioAllLevels')} value={level} onChange={(event) => { setLevel(event.target.value) }}>
        <option value="">{t('studioAllLevels')}</option>
        <option value="basic">{t('studioBasic')}</option>
        <option value="composite">{t('studioComposite')}</option>
      </select>
    </div>
    {visible.length === 0 && <div className="modeling-empty-state">
      <EmptyCatalogIcon size={36} />
      <p>{t('studioEmpty')}</p>
    </div>}
    <ul className="modeling-studio-records">
      {visible.map((item) => {
        const graph = versions.get(item.workflowId + '@' + (item.latestPublishedVersion ?? item.latestDraftVersion ?? 'draft'))
        const subflows = graph?.nodes.filter(node => node.kind === 'subworkflow') ?? []
        const upgrade = subflows.some(node =>
          contractChanged(node.reference, resolveReference(records, versions, node.reference)?.exposedContract))
        return <li key={item.workflowId} className={item.workflowId === id ? 'modeling-studio-record-active' : undefined}>
          <button type="button" onClick={() => { setId(item.workflowId); setAgainst(''); setRevision('') }}
            onDoubleClick={() => { if (graph !== undefined) onOpen(graph) }}>
            <span className="modeling-studio-record-head">
              <span className="modeling-studio-record-name">
                <WorkflowIcon size={15} />
                <strong>{item.label}</strong>
              </span>
              <span className="modeling-badge" data-tone={stateTones[item.status]}>{t(states[item.status])}</span>
            </span>
            <span className="modeling-studio-record-meta">
              <code className="modeling-code-pill">{item.workflowId}</code>
              {item.latestPublishedVersion !== undefined && <code className="modeling-code-pill">{item.latestPublishedVersion}</code>}
              {upgrade && <span className="modeling-badge" data-tone="warn"><AlertIcon size={11} /><span>{t('studioUpgrade')}</span></span>}
            </span>
          </button>
        </li>
      })}
    </ul>
    {record !== undefined && current !== undefined && <section className="modeling-studio-detail-card">
      <div className="modeling-studio-detail-bar">
        <label>{t('studioVersions')} <select value={current.version} onChange={(event) => { setRevision(event.target.value) }}>
          {available.map(item => <option key={item.version} value={item.version}>{item.version} · {t(states[item.status])}</option>)}
        </select></label>
        <button type="button" disabled={busy} onClick={() => { onOpen(current) }}>{t('studioOpen')}</button>
        <button type="button" disabled={busy} onClick={() => { onClone(current) }}>{t('studioClone')}</button>
        {record.status === 'published' && <button type="button" disabled={busy} onClick={() => { onRetire(record, 'archive') }}>{t('studioArchive')}</button>}
        {record.status !== 'published' && <button type="button" className="modeling-studio-danger" disabled={busy}
          onClick={() => { onRetire(record, 'delete') }}>{t('studioDelete')}</button>}
        <label>{t('studioCompare')} <select value={against} onChange={(event) => { setAgainst(event.target.value) }}>
          <option value="">—</option>{available.map(item => <option key={item.version}>{item.version}</option>)}
        </select></label>
      </div>
      {current.releaseNotes && <p className="modeling-studio-release-notes">{current.releaseNotes}</p>}
      {old !== undefined && diff !== undefined && <>
        <div className="modeling-studio-version-diff">
          {([old, current] as const).map((graph, index) => <div key={index} className="modeling-studio-diff-pane"><h4>{graph.version}</h4>
            <WorkflowCanvas key={graph.version} graph={graph} t={t} selectedEdge={undefined} selectedNode={undefined}
              errors={empty} annotations={index === 0 ? diff.beforeNotes : diff.afterNotes}
              onOpen={noAction} onSelect={noAction} classify={neutralTone} />
          </div>)}
        </div>
        {diff.edges.length > 0 && <ul className="modeling-studio-diff-edges">{diff.edges.map(([key, label]) => <li key={key}>{label}</li>)}</ul>}
        {diff.contract && <details className="modeling-studio-contract-diff">
          <summary><ChevronIcon size={13} className="modeling-summary-chevron" /><span>{t('studioEntry')}</span></summary>
          <div className="modeling-studio-contract-diff-grid">
            <pre>{JSON.stringify(old.exposedContract, null, 2)}</pre>
            <pre>{JSON.stringify(current.exposedContract, null, 2)}</pre>
          </div>
        </details>}
        {diff.beforeNotes.size === 0 && diff.afterNotes.size === 0 && diff.edges.length === 0 && !diff.contract
          && <p className="modeling-studio-status">{t('studioNoDiff')}</p>}
      </>}
    </section>}
  </div>
}
