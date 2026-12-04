/** ZIP pre-check, contract review and explicit install or overwrite confirmation. */
import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type { SkillImportPreview, SkillName } from '@modeling/dsh-modeling-protocol'

import type { ModelingClientTransport } from '../transport/client.ts'
import { SkillContractCard } from './SkillContractCard.tsx'
import { SkillDialog } from './SkillDialog.tsx'
import { AlertIcon, UploadIcon } from './SkillIcons.tsx'
import { skillErrorKeys } from './skill-ui.ts'
import type { SkillErrorKey, SkillTranslator } from './skill-ui.ts'

/** Upload inputs and result callbacks. */
export interface SkillImportDialogProps {
  readonly folders: ReadonlyMap<string, string>
  readonly folderId: string | null
  readonly signal: AbortSignal
  readonly transport: ModelingClientTransport
  readonly onClose: () => void
  readonly onInstalled: (name: SkillName) => void
  readonly t: SkillTranslator
}

/**
 * Keeps the upload separate from commit and requires overwrite consent for existing packages.
 * @param props - transport, optional target folder and close/install handlers.
 * @returns the modal import flow.
 */
export function SkillImportDialog({ folders, folderId, signal, transport, onClose, onInstalled, t }: SkillImportDialogProps): ReactNode {
  const [destination, setDestination] = useState(folderId ?? '')
  const [file, setFile] = useState<File | null>(null)
  const [busy, setBusy] = useState<'upload' | 'commit' | null>(null)
  const [error, setError] = useState<SkillErrorKey | null>(null)
  const [preview, setPreview] = useState<SkillImportPreview | null>(null)
  const [overwrite, setOverwrite] = useState(false)
  const request = useRef<AbortController | null>(null)
  const pending = useRef<string | null>(null)

  useEffect(() => () => {
    request.current?.abort()
    const importId = pending.current
    if (importId !== null && !signal.aborted) {
      void transport.call('modeling.skills.cancelImport', { importId }, signal).catch((_error: unknown) => {
        // The Host also expires unclaimed previews after a fixed lifetime.
      })
    }
  }, [transport, signal])

  async function submit() {
    const controller = new AbortController()
    request.current = controller
    const active = AbortSignal.any([signal, controller.signal])
    setError(null)
    setBusy(preview === null ? 'upload' : 'commit')
    try {
      if (preview === null && file !== null) {
        const query = destination === '' ? undefined : new URLSearchParams({ folderId: destination })
        const response = await transport.uploadStream('/api/modeling/upload/skill-zip', file, {
          signal: active, ...(query !== undefined && { query }),
        })
        if (active.aborted) return
        if (response.ok) {
          pending.current = response.value.importId
          setPreview(response.value)
        } else setError(skillErrorKeys[response.error.code])
      } else if (preview !== null) {
        const response = await transport.call('modeling.skills.commitImport', { importId: preview.importId, overwrite }, active)
        if (active.aborted) return
        if (response.ok) {
          pending.current = null
          onInstalled(response.value.skillName)
        } else {
          setError(skillErrorKeys[response.error.code])
          setPreview(null)
          setFile(null)
          setOverwrite(false)
          await transport.call('modeling.skills.cancelImport', { importId: preview.importId }, active)
          pending.current = null
        }
      }
    } catch (_error) {
      if (!active.aborted) setError('errorGeneric')
    } finally {
      if (!active.aborted) setBusy(null)
    }
  }

  const close = () => { if (busy !== 'commit') onClose() }
  const blocked = busy !== null || (preview === null ? file === null : preview.existsOnDisk && !overwrite)
  return (
    <SkillDialog title={t('importZip')} closeLabel={t('close')} onCancel={close}>
      <form onSubmit={(event) => {
        event.preventDefault()
        if (!blocked) void submit().catch(() => { setError('errorGeneric') })
      }}>
        {preview === null ? (
          <div className="modeling-skill-form">
            <label className="modeling-file-dropzone">
              <span className="modeling-file-dropzone-head"><UploadIcon size={16} /><span>{t('filePicker')}</span></span>
              <input type="file" accept=".zip,application/zip" disabled={busy !== null}
                onChange={(event) => { setFile(event.target.files?.[0] ?? null) }} />
            </label>
            <label>{t('selectedFolder')}
              <select value={destination} disabled={busy !== null} onChange={(event) => { setDestination(event.target.value) }}>
                <option value="">{t('defaultDestination')}</option>
                {[...folders].map(([id, label]) => <option key={id} value={id}>{label}</option>)}
              </select>
            </label>
          </div>
        ) : (
          <div className="modeling-import-review">
            <p>{t('reviewContract')}</p>
            <div className="modeling-detail-card">
              <dl className="modeling-skill-meta">
                <div className="modeling-meta-item">
                  <dt>{t('nativeName')}</dt>
                  <dd><code className="modeling-code-pill">{preview.kebabName}</code></dd>
                </div>
                {preview.legacyId !== undefined && (
                  <div className="modeling-meta-item">
                    <dt>{t('legacyName')}</dt>
                    <dd><code className="modeling-code-pill">{preview.legacyId}</code></dd>
                  </div>
                )}
                <div className="modeling-meta-item">
                  <dt>{t('description')}</dt>
                  <dd>{preview.description}</dd>
                </div>
              </dl>
            </div>
            <SkillContractCard contract={preview.ioContract} t={t} />
            {preview.existsOnDisk && (
              <div className="modeling-warning-box">
                <div className="modeling-warning-head">
                  <AlertIcon size={16} />
                  <p>{t('overwriteRequired')}</p>
                </div>
                <label className="modeling-checkbox-label"><input type="checkbox" checked={overwrite} disabled={busy !== null}
                  onChange={(event) => { setOverwrite(event.target.checked) }} /><span>{t('overwrite')}</span></label>
              </div>
            )}
          </div>
        )}
        {error !== null && <p className="modeling-skill-alert" role="alert"><AlertIcon size={15} /><span>{t(error)}</span></p>}
        <footer className="modeling-skill-actions">
          <button type="button" onClick={close} disabled={busy === 'commit'}>{t('cancel')}</button>
          <button type="submit" className="modeling-skill-primary" disabled={blocked}>
            {t(busy !== null ? 'loadingDetail' : preview === null ? 'precheck' : 'install')}
          </button>
        </footer>
      </form>
    </SkillDialog>
  )
}
