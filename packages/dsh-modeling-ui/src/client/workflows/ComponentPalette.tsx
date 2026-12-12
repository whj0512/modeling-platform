/** Read-only asset tree and draggable published workflow and control entries. */
import type { SkillTreeSnapshot, WorkflowDefinition, WorkflowId } from '@modeling/dsh-modeling-protocol'
import { useMemo } from 'react'

import { ChevronIcon, FolderIcon } from '../skills/SkillIcons.tsx'
import type { Locale } from '../workflow-copy.ts'
import type { PaletteItem } from './graph.ts'

interface ComponentPaletteProps {
  readonly tree: SkillTreeSnapshot
  readonly items: readonly PaletteItem[]
  readonly hazards: ReadonlyMap<WorkflowId, readonly WorkflowId[]>
  readonly t: Locale
  readonly onAdd: (index: number) => void
}

function contractLine(workflow: WorkflowDefinition, t: Locale) {
  return t('studioInputs') + ' ' + (workflow.exposedContract.inputs.join(', ') || '—') + ' · '
    + t('studioOutputs') + ' ' + (workflow.exposedContract.outputs.join(', ') || '—')
}

/**
 * @param props - current asset tree and drag sources.
 * @returns organized palette with drag and button affordances.
 */
export function ComponentPalette({ tree, items, hazards, t, onAdd }: ComponentPaletteProps) {
  const indexed = useMemo(() => items.map((item, index) => ({ item, index })), [items])
  function entry({ item, index }: typeof indexed[number]) {
    const graph = item.kind === 'subworkflow' ? item.workflow : undefined
    const cycle = graph === undefined ? undefined : hazards.get(graph.workflowId)
    return <button key={index} type="button" className={'modeling-studio-palette-item' + (cycle === undefined ? '' : ' modeling-studio-cycle')}
      data-kind={item.kind} draggable onDragStart={(event) => {
        event.dataTransfer.setData('application/modeling-node', String(index))
        event.dataTransfer.effectAllowed = 'copy'
      }} onClick={() => { onAdd(index) }}>
      <span>{item.kind === 'skill' ? item.skill.displayName : item.kind === 'subworkflow' ? item.workflow.label + ' · ' + item.workflow.version : item.label}</span>
      {graph !== undefined && <small>{graph.workflowId} · {contractLine(graph, t)}</small>}
      {cycle !== undefined && <small>{t('studioCycle')} · {cycle.join(' → ')}</small>}
    </button>
  }
  function folder(id: string, ancestors: ReadonlySet<string>): React.ReactNode {
    if (ancestors.has(id)) return null
    const next = new Set([...ancestors, id])
    return <>
      {indexed.filter(({ item }) => item.kind === 'skill' && item.skill.folderId === id).map(entry)}
      {tree.folders.filter(f => f.parentId === id).toSorted((a, b) => a.order - b.order).map(f =>
        <details key={f.folderId} open>
          <summary><ChevronIcon size={12} className="modeling-summary-chevron" /><FolderIcon size={13} /><span>{f.name}</span></summary>
          {folder(f.folderId, next)}
        </details>)}
    </>
  }
  const known = new Set(tree.folders.map(value => value.folderId))
  return <aside className="modeling-studio-palette" aria-label={t('studioPalette')}>
    <div className="modeling-studio-palette-group">
      <h3>{t('studioControls')}</h3>
      {indexed.filter(({ item }) => item.kind !== 'skill' && item.kind !== 'subworkflow').map(entry)}
    </div>
    <div className="modeling-studio-palette-group">
      <h3>{t('studioWorkflows')}</h3>
      {indexed.filter(({ item }) => item.kind === 'subworkflow').map(entry)}
    </div>
    <div className="modeling-studio-palette-group">
      <h3>{t('studioSkills')}</h3>
      {tree.folders.filter(value => value.parentId === null || !known.has(value.parentId)).map(value =>
        <details key={value.folderId} open>
          <summary><ChevronIcon size={12} className="modeling-summary-chevron" /><FolderIcon size={13} /><span>{value.name}</span></summary>
          {folder(value.folderId, new Set())}
        </details>)}
      {indexed.filter(({ item }) => item.kind === 'skill' && !known.has(item.skill.folderId)).map(entry)}
    </div>
  </aside>
}
