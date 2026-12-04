/** Owns the main Skill asset screen, live tree connection and catalog management actions. */
import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import { UNFILED_SKILL_FOLDER_ID } from '@modeling/dsh-modeling-protocol'
import type { Result, SkillFolderRecord, SkillName, SkillTreeSnapshot, WorkflowRecord } from '@modeling/dsh-modeling-protocol'

import type { ModelingClientTransport } from '../transport/client.ts'
import { SkillDetailDrawer } from './SkillDetailDrawer.tsx'
import { SkillDialog } from './SkillDialog.tsx'
import {
  AlertIcon, DetailsIcon, EmptyCatalogIcon, FolderIcon, FolderPlusIcon, GraphIcon, SearchIcon, UploadIcon, WorkflowIcon,
} from './SkillIcons.tsx'
import { SkillImportDialog } from './SkillImportDialog.tsx'
import { SkillRelationGraph } from './SkillRelationGraph.tsx'
import { SkillTreeView } from './SkillTreeView.tsx'
import { folderLabel, folderPaths, skillErrorKeys } from './skill-ui.ts'
import type { SkillErrorKey } from './skill-ui.ts'

/** Main-slot transport and plugin lifetime. */
export interface SkillAssetCenterPageProps extends PropsLocale<'modeling'> {
  readonly transport: ModelingClientTransport
  readonly pluginSignal: AbortSignal
}

type Modal = { readonly kind: 'import' }
  | { readonly kind: 'folder'; readonly folder: SkillFolderRecord | null; readonly parentId: string | null }
  | { readonly kind: 'delete'; readonly skillName: SkillName; readonly references: readonly WorkflowRecord[] }

/**
 * Renders the logical catalog and dispatches explicit management actions.
 * @param props - Harness main-slot properties.
 * @returns the Skill asset center.
 */
export function SkillAssetCenterPage({ transport, pluginSignal, t }: SkillAssetCenterPageProps): ReactNode {
  const [snapshot, setSnapshot] = useState<SkillTreeSnapshot | null>(null)
  const [query, setQuery] = useState('')
  const [folderId, setFolder] = useState<string | null>(null)
  const [skillName, setSkill] = useState<SkillName | null>(null)
  const [view, setView] = useState<'details' | 'graph'>('details')
  const [connection, setConnection] = useState<'loading' | 'disconnected' | 'ready'>('loading')
  const [error, setError] = useState<SkillErrorKey | null>(null)
  const [modal, setModal] = useState<Modal | null>(null)
  const [folderName, setFolderName] = useState('')
  const [busy, setBusy] = useState(false)
  const active = useRef<AbortSignal | null>(null)
  const inProgress = useRef(false)

  useEffect(() => {
    const controller = new AbortController()
    const signal = AbortSignal.any([pluginSignal, controller.signal])
    active.current = signal
    void transport.subscribeSse('/api/modeling/stream/skills', (frame) => {
      if (signal.aborted) return
      if (frame.ok) {
        setSnapshot(frame.value)
        setConnection('ready')
      } else setConnection('disconnected')
    }, {
      signal, onDisconnect: () => { setConnection('disconnected') },
    }).catch((_error: unknown) => { if (!signal.aborted) setConnection('disconnected') })
    return () => {
      active.current = null
      controller.abort()
    }
  }, [transport, pluginSignal])

  function perform<T>(operation: (signal: AbortSignal) => Promise<Result<T>>, done?: (value: T) => void) {
    const signal = active.current
    if (signal === null || signal.aborted || inProgress.current) return
    inProgress.current = true
    setBusy(true)
    setError(null)
    const run = async () => {
      try {
        const result = await operation(signal)
        if (signal.aborted) return
        if (result.ok) done?.(result.value)
        else setError(skillErrorKeys[result.error.code])
      } finally {
        inProgress.current = false
        if (!signal.aborted) setBusy(false)
      }
    }
    void run().catch((_error: unknown) => { if (!signal.aborted) setError('errorGeneric') })
  }

  const folders = snapshot?.folders ?? []
  const paths = folderPaths(folders, t)
  const currentFolder = folders.find(folder => folder.folderId === folderId)
  const entry = snapshot?.skillMeta.find(item => item.skillName === skillName)
  const canDeleteFolder = currentFolder !== undefined && currentFolder.folderId !== UNFILED_SKILL_FOLDER_ID
    && !folders.some(folder => folder.parentId === folderId) && snapshot?.skillMeta.some(item => item.folderId === folderId) === false

  function openFolderDialog(folder: SkillFolderRecord | null, parentId: string | null) {
    setError(null)
    setFolderName(folder === null ? '' : folderLabel(folder, t))
    setModal({ kind: 'folder', folder, parentId })
  }

  function move(name: SkillName, target: string) {
    perform(signal => transport.call('modeling.skills.moveSkill', { skillName: name, folderId: target }, signal))
  }

  return (
    <section className="modeling-skill-center">
      <header className="modeling-skill-header">
        <h1>{t('panel')}</h1>
        <div className="modeling-search-field">
          <SearchIcon size={15} className="modeling-search-icon" />
          <input type="search" aria-label={t('search')} placeholder={t('search')} value={query}
            onChange={(event) => { setQuery(event.target.value) }} />
        </div>
        <button type="button" className="modeling-skill-primary" disabled={snapshot === null}
          onClick={() => { setModal({ kind: 'import' }) }}>
          <UploadIcon size={15} />
          <span>{t('importZip')}</span>
        </button>
      </header>
      {connection !== 'ready' && (
        <p className="modeling-skill-status" data-state={connection} role="status">
          <span className="modeling-status-dot" aria-hidden="true" />
          <span>{t(connection)}</span>
        </p>
      )}
      {error !== null && modal === null && (
        <p className="modeling-skill-alert" role="alert"><AlertIcon size={15} /><span>{t(error)}</span></p>
      )}
      {snapshot !== null && (
        <div className="modeling-skill-workspace">
          <nav aria-label={t('folderTree')} className="modeling-skill-sidebar">
            <div className="modeling-sidebar-head">
              <h2>{t('folderTree')}</h2>
              <button type="button" className="modeling-btn-compact" onClick={() => { openFolderDialog(null, null) }}>
                <FolderPlusIcon size={13} />
                <span>{t('newFolder')}</span>
              </button>
            </div>
            {currentFolder !== undefined && (
              <div className="modeling-skill-folder-actions">
                <div className="modeling-folder-actions-title">
                  <FolderIcon open size={14} />
                  <strong>{folderLabel(currentFolder, t)}</strong>
                </div>
                <div className="modeling-skill-actions">
                  <button type="button" className="modeling-btn-compact" onClick={() => { openFolderDialog(null, currentFolder.folderId) }}>
                    {t('newSubfolder')}
                  </button>
                  <button type="button" className="modeling-btn-compact"
                    onClick={() => { openFolderDialog(currentFolder, currentFolder.parentId) }}>
                    {t('renameFolder')}
                  </button>
                  {canDeleteFolder && <button type="button" className="modeling-btn-compact modeling-skill-danger" disabled={busy}
                    onClick={() => {
                      perform(signal => transport.call('modeling.skills.deleteFolder', { folderId: currentFolder.folderId }, signal), () => {
                        setFolder(null)
                      })
                    }}>{t('deleteFolder')}</button>}
                </div>
              </div>
            )}
            <SkillTreeView snapshot={snapshot} query={query} folderId={folderId} skillName={skillName} t={t} onMove={move}
              onFolder={(id) => { setFolder(id) }}
              onSkill={(name) => {
                setSkill(name)
                setFolder(snapshot.skillMeta.find(item => item.skillName === name)?.folderId ?? null)
              }} />
          </nav>
          <div className="modeling-skill-content">
            <div className="modeling-content-topbar">
              <div role="group" aria-label={t('panel')} className="modeling-skill-switch">
                <button type="button" aria-pressed={view === 'details'} onClick={() => { setView('details') }}>
                  <DetailsIcon size={14} />
                  <span>{t('details')}</span>
                </button>
                <button type="button" aria-pressed={view === 'graph'} onClick={() => { setView('graph') }}>
                  <GraphIcon size={14} />
                  <span>{t('graph')}</span>
                </button>
              </div>
              {view === 'details' && entry !== undefined && (
                <div className="modeling-skill-actions modeling-skill-management">
                  <label>{t('move')}
                    <select value={entry.folderId} disabled={busy} onChange={(event) => { move(entry.skillName, event.target.value) }}>
                      {[...paths].map(([id, label]) => <option key={id} value={id}>{label}</option>)}
                    </select>
                  </label>
                  <button type="button" className="modeling-btn-compact" disabled={busy} onClick={() => {
                    const method = entry.status === 'archived' ? 'modeling.skills.restoreSkill' : 'modeling.skills.archiveSkill'
                    perform(signal => transport.call(method, { skillName: entry.skillName }, signal))
                  }}>{t(entry.status === 'archived' ? 'restoreSkill' : 'archiveSkill')}</button>
                  {entry.canDelete && <button type="button" className="modeling-btn-compact modeling-skill-danger" disabled={busy}
                    onClick={() => {
                      perform(signal => transport.call('modeling.skills.inspectDeleteImpact', { skillName: entry.skillName }, signal),
                        (references) => {
                          setModal({ kind: 'delete', skillName: entry.skillName, references })
                        })
                    }}>{t('deleteSkill')}</button>}
                </div>
              )}
            </div>
            {view === 'graph' ? (
              <SkillRelationGraph snapshot={snapshot} skillName={skillName} transport={transport} signal={pluginSignal} t={t}
                onFocus={(name) => { setSkill(name) }} onRelations={(request) => {
                  perform(signal => transport.call('modeling.skills.setCustomRelations', request, signal))
                }} />
            ) : entry === undefined ? (
              <div className="modeling-empty-state">
                <EmptyCatalogIcon size={36} />
                <p>{t('selectSkill')}</p>
              </div>
            ) : (
              <SkillDetailDrawer key={entry.skillName} entry={entry} transport={transport} signal={pluginSignal} t={t} />
            )}
          </div>
        </div>
      )}
      {modal?.kind === 'import' && (
        <SkillImportDialog folders={paths} folderId={currentFolder?.folderId ?? null} transport={transport} signal={pluginSignal} t={t}
          onClose={() => { setModal(null) }} onInstalled={(name) => {
            setQuery('')
            setView('details')
            setSkill(name)
            setModal(null)
          }} />
      )}
      {modal?.kind === 'folder' && (
        <SkillDialog title={t(modal.folder === null ? 'newFolder' : 'renameFolder')} closeLabel={t('close')}
          onCancel={() => { if (!busy) setModal(null) }}>
          <form onSubmit={(event) => {
            event.preventDefault()
            const name = folderName.trim()
            if (name === '') return
            const id = modal.folder?.folderId
            perform(signal => id === undefined
              ? transport.call('modeling.skills.createFolder', { name, parentId: modal.parentId }, signal)
              : transport.call('modeling.skills.renameFolder', { name, folderId: id }, signal), (folder) => {
              setFolder(folder.folderId)
              setModal(null)
            })
          }}>
            <div className="modeling-skill-form">
              <label>{t('folderName')}<input required maxLength={128} value={folderName}
                onChange={(event) => { setFolderName(event.target.value) }} /></label>
            </div>
            {error !== null && <p className="modeling-skill-alert" role="alert"><AlertIcon size={15} /><span>{t(error)}</span></p>}
            <footer className="modeling-skill-actions">
              <button type="button" disabled={busy} onClick={() => { setModal(null) }}>{t('cancel')}</button>
              <button type="submit" className="modeling-skill-primary" disabled={busy || folderName.trim() === ''}>
                {t(modal.folder === null ? 'create' : 'rename')}
              </button>
            </footer>
          </form>
        </SkillDialog>
      )}
      {modal?.kind === 'delete' && (
        <SkillDialog title={t('deleteSkill')} closeLabel={t('close')} onCancel={() => { if (!busy) setModal(null) }}>
          <p><code className="modeling-code-pill">{modal.skillName}</code></p>
          <p>{t(modal.references.length === 0 ? 'deletePrompt' : 'referenced')}</p>
          {modal.references.length > 0 && (
            <ul className="modeling-workflow-list">
              {modal.references.map(workflow => (
                <li key={workflow.workflowId} className="modeling-workflow-item">
                  <WorkflowIcon size={13} />
                  <span>{workflow.label}</span>
                </li>
              ))}
            </ul>
          )}
          {error !== null && <p className="modeling-skill-alert" role="alert"><AlertIcon size={15} /><span>{t(error)}</span></p>}
          <footer className="modeling-skill-actions">
            <button type="button" disabled={busy} onClick={() => { setModal(null) }}>{t('cancel')}</button>
            {modal.references.length > 0 ? (
              <button type="button" disabled={busy} onClick={() => {
                perform(signal => transport.call('modeling.skills.archiveSkill', { skillName: modal.skillName }, signal), () => { setModal(null) })
              }}>{t('archiveSkill')}</button>
            ) : (
              <button type="button" className="modeling-skill-danger" disabled={busy} onClick={() => {
                perform(signal => transport.call('modeling.skills.deleteSkill', { skillName: modal.skillName }, signal), () => {
                  setSkill(null)
                  setModal(null)
                })
              }}>{t('delete')}</button>
            )}
          </footer>
        </SkillDialog>
      )}
    </section>
  )
}
