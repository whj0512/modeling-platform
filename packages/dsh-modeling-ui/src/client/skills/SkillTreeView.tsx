/** Renders the logical Skill tree with disclosure controls and native drag-and-drop filing. */
import { useState } from 'react'
import type { ReactNode } from 'react'
import type { SkillFolderRecord, SkillName, SkillTreeEntry, SkillTreeSnapshot } from '@modeling/dsh-modeling-protocol'

import { ChevronIcon, FolderIcon } from './SkillIcons.tsx'
import { folderLabel } from './skill-ui.ts'
import type { SkillTranslator } from './skill-ui.ts'

/** Inputs for the logical directory tree. */
export interface SkillTreeViewProps {
  readonly snapshot: SkillTreeSnapshot
  readonly query: string
  readonly folderId: string | null
  readonly skillName: SkillName | null
  readonly onFolder: (id: string) => void
  readonly onSkill: (name: SkillName) => void
  readonly onMove: (name: SkillName, folderId: string) => void
  readonly t: SkillTranslator
}

const dragType = 'application/x-modeling-skill'

/**
 * Displays the subset of the tree matching the query and the paths to those entries.
 * @param props - snapshot and selection/filing actions.
 * @returns hierarchical folders and Skill buttons.
 */
export function SkillTreeView({ snapshot, query, folderId, skillName, onFolder, onSkill, onMove, t }: SkillTreeViewProps): ReactNode {
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set())
  const [dropTarget, setDropTarget] = useState<string | null>(null)
  const search = query.trim().toLocaleLowerCase()
  const folders = new Map<string | null, SkillFolderRecord[]>()
  const skills = new Map<string, SkillTreeEntry[]>()
  for (const folder of snapshot.folders) {
    const siblings = folders.get(folder.parentId) ?? []
    siblings.push(folder)
    folders.set(folder.parentId, siblings)
  }
  for (const skill of snapshot.skillMeta) {
    const items = skills.get(skill.folderId) ?? []
    items.push(skill)
    skills.set(skill.folderId, items)
  }

  function renderFolder(folder: SkillFolderRecord, ancestorMatches = false): ReactNode {
    const id = folder.folderId
    const label = folderLabel(folder, t)
    const match = ancestorMatches || label.toLocaleLowerCase().includes(search)
    const children = (folders.get(id) ?? []).map(child => renderFolder(child, match)).filter(child => child !== null)
    const items = (skills.get(id) ?? []).filter(item => match
      || [item.displayName, item.skillName, item.legacyId].some(value => value?.toLocaleLowerCase().includes(search)))
    if (!match && children.length + items.length === 0) return null
    const expanded = search !== '' || !collapsed.has(id)
    return (
      <li key={id}>
        <div className="modeling-tree-folder" data-drop={dropTarget === id}
          onDragOver={(event) => {
            if (!event.dataTransfer.types.includes(dragType)) return
            event.preventDefault()
            event.dataTransfer.dropEffect = 'move'
            setDropTarget(id)
          }}
          onDragLeave={(event) => {
            if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDropTarget(null)
          }}
          onDrop={(event) => {
            event.preventDefault()
            setDropTarget(null)
            const name = event.dataTransfer.getData(dragType)
            const item = snapshot.skillMeta.find(candidate => candidate.skillName === name)
            if (item !== undefined && item.folderId !== id) onMove(item.skillName, id)
          }}
        >
          <button type="button" className="modeling-tree-toggle" aria-label={t(expanded ? 'collapse' : 'expand') + ' ' + label}
            aria-expanded={expanded} disabled={search !== ''}
            onClick={() => {
              setCollapsed((previous) => {
                const next = new Set(previous)
                if (expanded) next.add(id)
                else next.delete(id)
                return next
              })
            }}
          ><ChevronIcon size={13} /></button>
          <button type="button" className="modeling-tree-folder-btn" aria-pressed={folderId === id} onClick={() => { onFolder(id) }}>
            <FolderIcon open={expanded} size={14} />
            <span>{label}</span>
            {children.length + items.length > 0 && (
              <span className="modeling-tree-count" aria-hidden="true">{children.length + items.length}</span>
            )}
          </button>
        </div>
        {expanded && (
          <ul>
            {children}
            {items.map(item => (
              <li key={item.skillName}>
                <button type="button" className="modeling-tree-skill" aria-pressed={skillName === item.skillName}
                  data-archived={item.status === 'archived'} data-security={item.securityLevel}
                  data-missing={item.physicalStatus === 'missing'} draggable
                  onDragStart={(event) => {
                    event.dataTransfer.setData(dragType, item.skillName)
                    event.dataTransfer.effectAllowed = 'move'
                  }}
                  onDragEnd={() => { setDropTarget(null) }}
                  onClick={() => { onSkill(item.skillName) }}
                >
                  <span className="modeling-skill-dot" aria-hidden="true" />
                  <span className="modeling-tree-skill-label">{item.displayName}</span>
                  {item.physicalStatus === 'missing' && (
                    <small className="modeling-badge modeling-skill-missing" data-tone="danger">{t('missing')}</small>
                  )}
                  {item.status === 'archived' && <small className="modeling-badge">{t('archived')}</small>}
                </button>
              </li>
            ))}
            {children.length + items.length === 0 && <li className="modeling-tree-empty">{t('emptyFolder')}</li>}
          </ul>
        )}
      </li>
    )
  }

  const tree = (folders.get(null) ?? []).map(folder => renderFolder(folder)).filter(folder => folder !== null)
  return tree.length === 0 ? <p className="modeling-empty-state-compact">{t('noMatches')}</p>
    : <ul className="modeling-skill-tree">{tree}</ul>
}
