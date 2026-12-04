/** Displays a focused relationship graph and allows user-defined catalog relationships. */
import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import type { ModelingRpcRequest, SkillGraphEdge, SkillName, SkillTreeSnapshot, SkillRelationGraph as RelationGraph } from '@modeling/dsh-modeling-protocol'

import type { ModelingClientTransport } from '../transport/client.ts'
import { AlertIcon, GraphIcon, WorkflowIcon } from './SkillIcons.tsx'
import { skillErrorKeys } from './skill-ui.ts'
import type { SkillErrorKey, SkillTranslator } from './skill-ui.ts'

/** Current tree, graph focus and relationship management. */
export interface SkillRelationGraphProps {
  readonly snapshot: SkillTreeSnapshot
  readonly skillName: SkillName | null
  readonly signal: AbortSignal
  readonly transport: ModelingClientTransport
  readonly onFocus: (name: SkillName) => void
  readonly onRelations: (request: ModelingRpcRequest<'modeling.skills.setCustomRelations'>) => void
  readonly t: SkillTranslator
}

/**
 * Shows the selected Skill with incoming and outgoing edges. Connected nodes can become the graph focus.
 * @param props - current graph context and actions.
 * @returns relationship graph with a read/write form for catalog-only relationships.
 */
export function SkillRelationGraph({
  snapshot, skillName, signal, transport, onFocus, onRelations, t,
}: SkillRelationGraphProps): ReactNode {
  const [graph, setGraph] = useState<RelationGraph | null>(null)
  const [error, setError] = useState<SkillErrorKey | null>(null)
  const [related, setRelated] = useState('')
  const [label, setLabel] = useState('')

  useEffect(() => {
    const request = new AbortController()
    const active = AbortSignal.any([signal, request.signal])
    void transport.call('modeling.skills.getRelationGraph', {}, active).then((result) => {
      if (active.aborted) return
      if (result.ok) {
        setGraph(result.value)
        setError(null)
      } else setError(skillErrorKeys[result.error.code])
    }).catch((_error: unknown) => { if (!active.aborted) setError('errorGeneric') })
    return () => { request.abort() }
  }, [transport, signal, snapshot])

  const focus = snapshot.skillMeta.find(node => node.skillName === skillName) ?? snapshot.skillMeta[0]
  const names = new Map(snapshot.skillMeta.map(node => [node.skillName, node.displayName]))
  if (error !== null) return <p className="modeling-skill-alert" role="alert"><AlertIcon size={15} /><span>{t(error)}</span></p>
  if (focus === undefined) return <div className="modeling-empty-state"><GraphIcon size={30} /><p>{t('noRelations')}</p></div>
  if (graph === null) return <p className="modeling-skill-muted" role="status">{t('loadingDetail')}</p>

  const incoming = graph.edges.filter(edge => edge.kind !== 'workflow-ref' && edge.to === focus.skillName)
  const outgoing = graph.edges.filter(edge => edge.from === focus.skillName)
  const target = snapshot.skillMeta.find(node => node.skillName === related && node.skillName !== focus.skillName
    && !focus.customRelations.some(relation => relation.skillName === node.skillName))

  function nodeLink(edge: SkillGraphEdge, direction: 'incoming' | 'outgoing', index: number): ReactNode {
    const neighbor = edge.kind === 'workflow-ref' ? null : direction === 'incoming' ? edge.from : edge.to
    const caption = edge.kind === 'contract-flow' ? edge.artifacts.join(', ') : edge.kind === 'folder-sibling' ? edge.label : undefined
    return (
      <li key={index} data-relation={edge.kind}>
        {edge.kind === 'workflow-ref' ? (
          <strong className="modeling-relation-workflow-label"><WorkflowIcon size={14} /><span>{edge.workflow.label}</span></strong>
        ) : (
          neighbor !== null && (
            <button type="button" className="modeling-relation-node-btn" onClick={() => { onFocus(neighbor) }}>
              {names.get(neighbor) ?? neighbor}
            </button>
          )
        )}
        <small>{t(edge.kind)}{caption === undefined ? '' : ' · ' + caption}</small>
      </li>
    )
  }

  return (
    <section className="modeling-skill-graph">
      <div className="modeling-graph-toolbar">
        <label>{t('graphFocus')}
          <select value={focus.skillName} onChange={(event) => {
            const candidate = snapshot.skillMeta.find(node => node.skillName === event.target.value)
            if (candidate !== undefined) onFocus(candidate.skillName)
          }}>
            {snapshot.skillMeta.map(node => <option key={node.skillName} value={node.skillName}>{node.displayName}</option>)}
          </select>
        </label>
        <div className="modeling-graph-legend" aria-hidden="true">
          {(['contract-flow', 'folder-sibling', 'workflow-ref'] as const).map(kind => (
            <span key={kind} className="modeling-legend-item">
              <span className="modeling-legend-swatch" data-relation={kind} />
              <span>{t(kind)}</span>
            </span>
          ))}
        </div>
      </div>
      {incoming.length + outgoing.length === 0 ? (
        <div className="modeling-empty-state modeling-canvas-grid"><GraphIcon size={30} /><p>{t('noRelations')}</p></div>
      ) : (
        <div className="modeling-graph-canvas modeling-canvas-grid">
          <div className="modeling-relation-network" aria-label={t('graph')}>
            <div className="modeling-relation-column" data-direction="incoming">
              {incoming.length > 0 && <span className="modeling-relation-col-label" aria-hidden="true">{t('incoming')}</span>}
              <ul aria-label={t('incoming')}>{incoming.map((edge, index) => nodeLink(edge, 'incoming', index))}</ul>
            </div>
            <div className="modeling-network-focus">
              <strong>{focus.displayName}</strong>
              <code>{focus.skillName}</code>
            </div>
            <div className="modeling-relation-column" data-direction="outgoing">
              {outgoing.length > 0 && <span className="modeling-relation-col-label" aria-hidden="true">{t('outgoing')}</span>}
              <ul aria-label={t('outgoing')}>{outgoing.map((edge, index) => nodeLink(edge, 'outgoing', index))}</ul>
            </div>
          </div>
        </div>
      )}
      <section className="modeling-detail-card">
        <div className="modeling-section-head">
          <GraphIcon size={15} />
          <h3>{t('customRelations')}</h3>
        </div>
        <ul className="modeling-relation-list">
          {focus.customRelations.map(relation => (
            <li key={relation.skillName} className="modeling-relation-row">
              <span>{names.get(relation.skillName) ?? relation.skillName} · {relation.label}</span>
              <button type="button" className="modeling-btn-compact" onClick={() => {
                onRelations({ skillName: focus.skillName, customRelations: focus.customRelations.filter(item => item !== relation) })
              }}>{t('removeRelation')}</button>
            </li>
          ))}
        </ul>
        <form className="modeling-relation-form" onSubmit={(event) => {
          event.preventDefault()
          if (target === undefined || label.trim() === '') return
          onRelations({
            skillName: focus.skillName, customRelations: [...focus.customRelations, { skillName: target.skillName, label: label.trim() }],
          })
          setRelated('')
          setLabel('')
        }}>
          <label>{t('relatedSkill')}
            <select value={related} onChange={(event) => { setRelated(event.target.value) }}>
              <option value="">{t('none')}</option>
              {snapshot.skillMeta.filter(node => node.skillName !== focus.skillName
                && !focus.customRelations.some(relation => relation.skillName === node.skillName))
                .map(node => <option key={node.skillName} value={node.skillName}>{node.displayName}</option>)}
            </select>
          </label>
          <label>{t('relationLabel')}<input value={label} onChange={(event) => { setLabel(event.target.value) }} /></label>
          <button type="submit" disabled={target === undefined || label.trim() === ''}>{t('addRelation')}</button>
        </form>
      </section>
    </section>
  )
}
