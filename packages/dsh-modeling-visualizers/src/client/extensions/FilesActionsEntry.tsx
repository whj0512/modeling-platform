/** Adds project operations to the native, Session-scoped files toolbar. */
import { useEffect, useId, useRef, useState } from 'react'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { ModelingClientTransport } from '@modeling/dsh-modeling-ui/client/transport'
import { baselineUploadQuerySchema } from '@modeling/dsh-modeling-protocol'

import { VersionHistoryPopover } from './VersionHistoryPopover.tsx'

type FilesActionsEntryProps =
  & Pick<PropsRuntime<'sidebar.right.tab.files.actions'>, 'absolutePath' | 'sessionId'>
  & PropsLocale<'modelingFiles'>
  & {
    readonly transport: ModelingClientTransport
    readonly openDiff?: (uri: string) => void
    readonly pluginSignal: AbortSignal
  }

/**
 * Opens the version history or raw baseline source upload for the file-tree workspace.
 * @param props - native Slot owner props, translation and authenticated transport.
 * @returns the two file-tree actions and the active dialog.
 */
export function FilesActionsEntry({ absolutePath, sessionId, transport, pluginSignal, t, openDiff }: FilesActionsEntryProps) {
  const [mode, setMode] = useState<'history' | 'import' | undefined>()
  const [baselineId, setBaselineId] = useState('')
  const [files, setFiles] = useState<readonly File[]>([])
  const [uploading, setUploading] = useState(false)
  const [feedback, setFeedback] = useState('')
  const dialog = useRef<HTMLDialogElement>(null)
  const request = useRef<AbortController | undefined>(undefined)
  const titleId = useId()

  useEffect(() => {
    const element = dialog.current
    if (mode === undefined || element === null) return
    const controller = new AbortController()
    request.current = controller
    element.showModal()
    return () => {
      controller.abort()
      element.close()
      request.current = undefined
    }
  }, [mode, absolutePath])

  function show(next: 'history' | 'import') {
    setBaselineId('')
    setFiles([])
    setUploading(false)
    setFeedback('')
    setMode(next)
  }

  async function upload(): Promise<void> {
    const active = request.current
    if (active === undefined || files.length === 0 || uploading) return
    const signal = AbortSignal.any([active.signal, pluginSignal])
    setUploading(true)
    setFeedback('')
    try {
      const project = await transport.call('modeling.projects.resolveByWorkspace', { workspaceRoot: absolutePath }, signal)
      if (!project.ok) throw new Error(project.error.message)
      const selected = files.map(file => ({
        file, query: baselineUploadQuerySchema.parse({
          projectId: project.value.projectId, baselineId: baselineId.trim(), filename: file.name,
        }),
      }))
      for (const { file, query } of selected) {
        const result = await transport.uploadStream('/api/modeling/upload/baseline-doc', file, { query: new URLSearchParams(query), signal })
        if (!result.ok) throw new Error(result.error.message)
      }
      if (!signal.aborted) setFeedback(t('uploaded'))
    } catch (error) {
      if (!signal.aborted) setFeedback(error instanceof Error ? t('error') + ' ' + error.message : t('error'))
    } finally {
      if (!signal.aborted) setUploading(false)
    }
  }

  return <div className="modeling-file-actions">
    <button type="button" onClick={() => { show('history') }}>{t('history')}</button>
    <button type="button" onClick={() => { show('import') }}>{t('import')}</button>
    {mode === undefined ? null : <dialog
      className="modeling-file-dialog" aria-labelledby={titleId} ref={dialog}
      onCancel={(event) => { event.preventDefault(); setMode(undefined) }}
    >
      <header className="modeling-file-dialog-header">
        <h2 id={titleId}>{t(mode === 'history' ? 'historyTitle' : 'importTitle')}</h2>
        <button type="button" onClick={() => { setMode(undefined) }}>{t('close')}</button>
      </header>
      {mode === 'history'
        ? <VersionHistoryPopover key={absolutePath} workspaceRoot={absolutePath} sessionId={sessionId}
          {...(openDiff ? { openDiff: (uri: string) => { setMode(undefined); openDiff(uri) } } : {})}
          transport={transport} pluginSignal={pluginSignal} t={t} />
        : <form className="modeling-file-form" onSubmit={(event) => {
          event.preventDefault()
          void upload().catch((error: unknown) => { setFeedback(error instanceof Error ? error.message : t('error')) })
        }}>
          <label>{t('baselineId')}<input required value={baselineId} onChange={(event) => { setBaselineId(event.currentTarget.value) }} /></label>
          <label>{t('files')}<input type="file" accept=".docx,.pdf,.md" multiple required
            onChange={(event) => { setFiles(Array.from(event.currentTarget.files ?? [])) }} /></label>
          <button type="submit" disabled={uploading || files.length === 0}>{t(uploading ? 'working' : 'upload')}</button>
          <output aria-live="polite">{feedback}</output>
        </form>}
    </dialog>}
  </div>
}
