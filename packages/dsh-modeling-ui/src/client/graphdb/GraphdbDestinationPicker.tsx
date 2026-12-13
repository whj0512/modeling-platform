/** Reusable GraphDB service address probe, repository selector and inline repository creator. */
import type { GraphdbRepositorySummary } from '@modeling/dsh-modeling-protocol'
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import type { ReactNode } from 'react'

import { AlertIcon, CheckCircleIcon, CloseIcon, PlusIcon, RefreshIcon } from '../skills/SkillIcons.tsx'
import type { ModelingClientTransport } from '../transport/client.ts'
import type { Locale } from '../workflow-copy.ts'

/** Default local GraphDB service endpoint probed first when no address is supplied. */
export const DEFAULT_GRAPHDB_URL = 'http://localhost:7200'

const REPO_ID_PATTERN = /^[\p{L}\p{N}_-]+$/u

/**
 * Validates that a GraphDB service URL uses HTTP(S) without credentials, query or fragment.
 * @param raw - user-supplied URL text.
 * @returns true when the address can be passed to Host GraphDB routes.
 */
export function isValidGraphdbUrl(raw: string): boolean {
  const trimmed = raw.trim()
  if (trimmed === '') return false
  try {
    const parsed = new URL(trimmed)
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:')
      && parsed.username === '' && parsed.password === '' && parsed.search === '' && parsed.hash === ''
  } catch {
    return false
  }
}

/**
 * Normalizes a valid GraphDB URL by stripping trailing path slashes.
 * @param raw - user-supplied URL text.
 * @returns trimmed URL without trailing slash.
 */
export function normalizeGraphdbUrlText(raw: string): string {
  const trimmed = raw.trim()
  try {
    const parsed = new URL(trimmed)
    const path = parsed.pathname === '/' ? '' : parsed.pathname.replace(/\/+$/, '')
    return parsed.origin + path
  } catch {
    return trimmed.replace(/\/+$/, '')
  }
}

/**
 * Validates that a GraphDB repository ID matches server and protocol constraints.
 * @param raw - user-supplied repository identifier.
 * @returns true when the identifier is non-empty and safe.
 */
export function isValidGraphdbRepoId(raw: string): boolean {
  const trimmed = raw.trim()
  return trimmed.length > 0 && trimmed.length <= 128 && REPO_ID_PATTERN.test(trimmed)
}

/** Props for the interactive GraphDB server and repository selector. */
export interface GraphdbDestinationPickerProps {
  readonly repoUrl: string
  readonly repoId: string
  readonly transport: ModelingClientTransport
  readonly t: Locale
  readonly disabled?: boolean
  readonly requiredUrl?: boolean
  readonly requiredRepo?: boolean
  readonly pluginSignal?: AbortSignal
  readonly onRepoUrlChange: (repoUrl: string) => void
  readonly onRepoIdChange: (repoId: string) => void
}

type ProbeState = {
  readonly status: 'idle' | 'probing' | 'reachable' | 'unreachable'
  readonly probedUrl: string
  readonly repositories: readonly GraphdbRepositorySummary[]
  readonly error?: string
}

function combinedSignal(controller: AbortController, outer?: AbortSignal): AbortSignal {
  return outer === undefined ? controller.signal : AbortSignal.any([controller.signal, outer])
}

/**
 * Lets users probe GraphDB (defaulting to localhost:7200), choose/enter a repository, or create a new one.
 * @param props - current destination, Host RPC transport, locale bindings and change callbacks.
 * @returns interactive GraphDB target picker panel.
 */
export function GraphdbDestinationPicker({
  repoUrl, repoId, transport, t, disabled = false, requiredUrl = true, requiredRepo = true,
  pluginSignal, onRepoUrlChange, onRepoIdChange,
}: GraphdbDestinationPickerProps): ReactNode {
  const urlInputId = useId()
  const repoControlId = useId()
  const newRepoInputId = useId()
  const newTitleInputId = useId()

  const [probe, setProbe] = useState<ProbeState>({ status: 'idle', probedUrl: '', repositories: [] })
  const [manualRepo, setManualRepo] = useState(false)
  const [createOpen, setCreateOpen] = useState(false)
  const [newRepoId, setNewRepoId] = useState('')
  const [newRepoTitle, setNewRepoTitle] = useState('')
  const [initSchema, setInitSchema] = useState(true)
  const [creating, setCreating] = useState(false)
  const [createError, setCreateError] = useState<string>()
  const [notice, setNotice] = useState<string>()

  const probeController = useRef<AbortController | undefined>(undefined)
  const createController = useRef<AbortController | undefined>(undefined)
  const probeSeq = useRef(0)
  const mountUrlRef = useRef(repoUrl)
  const repoIdRef = useRef(repoId)
  repoIdRef.current = repoId
  const onRepoUrlChangeRef = useRef(onRepoUrlChange)
  onRepoUrlChangeRef.current = onRepoUrlChange
  const onRepoIdChangeRef = useRef(onRepoIdChange)
  onRepoIdChangeRef.current = onRepoIdChange

  const effectiveUrl = repoUrl.trim() === '' ? DEFAULT_GRAPHDB_URL : repoUrl
  const urlValid = isValidGraphdbUrl(effectiveUrl)
  const repoValid = repoId.trim() === '' ? !requiredRepo : isValidGraphdbRepoId(repoId)

  const runProbe = useCallback((candidateUrl: string) => {
    const trimmed = candidateUrl.trim()
    if (!isValidGraphdbUrl(trimmed)) return
    const normalized = normalizeGraphdbUrlText(trimmed)
    probeController.current?.abort()
    const controller = new AbortController()
    probeController.current = controller
    const seq = ++probeSeq.current
    const signal = combinedSignal(controller, pluginSignal)
    setProbe(prev => ({ status: 'probing', probedUrl: normalized, repositories: prev.repositories }))
    void transport.call('modeling.graph.listRepositories', { repoUrl: normalized }, signal)
      .then((result) => {
        if (signal.aborted || seq !== probeSeq.current) return
        if (!result.ok) {
          setProbe({ status: 'unreachable', probedUrl: normalized, repositories: [], error: result.error.message })
          return
        }
        const { reachable, repositories, error } = result.value
        setProbe({
          status: reachable ? 'reachable' : 'unreachable',
          probedUrl: result.value.repoUrl,
          repositories,
          ...(error === undefined ? {} : { error }),
        })
        if (reachable && repositories.length > 0 && repoIdRef.current.trim() === '') {
          const preferred = repositories.find(item => item.writable) ?? repositories[0]
          if (preferred !== undefined) onRepoIdChangeRef.current(preferred.id)
        }
      })
      .catch((error: unknown) => {
        if (signal.aborted || seq !== probeSeq.current) return
        const message = error instanceof Error ? error.message : t('graphdbUnreachable')
        setProbe({ status: 'unreachable', probedUrl: normalized, repositories: [], error: message })
      })
  }, [pluginSignal, t, transport])

  const runProbeRef = useRef(runProbe)
  runProbeRef.current = runProbe

  useEffect(() => {
    const initial = mountUrlRef.current.trim() === '' ? DEFAULT_GRAPHDB_URL : mountUrlRef.current
    if (mountUrlRef.current.trim() === '') onRepoUrlChangeRef.current(DEFAULT_GRAPHDB_URL)
    if (isValidGraphdbUrl(initial)) runProbeRef.current(initial)
    return () => {
      probeController.current?.abort()
      createController.current?.abort()
    }
  }, [])

  const hasDetectedRepos = probe.status === 'reachable' && probe.repositories.length > 0
  const trimmedRepoId = repoId.trim()
  const listedInDetected = trimmedRepoId !== '' && probe.repositories.some(item => item.id === trimmedRepoId)
  const showSelect = hasDetectedRepos && !manualRepo && (trimmedRepoId === '' || listedInDetected)
  const showNotListedHint = hasDetectedRepos && trimmedRepoId !== '' && !listedInDetected

  function handleCreateSubmit(): void {
    if (disabled || creating) return
    const targetUrl = effectiveUrl.trim()
    const candidateId = newRepoId.trim()
    if (!isValidGraphdbUrl(targetUrl)) {
      setCreateError(t('graphdbInvalidUrl'))
      return
    }
    if (!isValidGraphdbRepoId(candidateId)) {
      setCreateError(t('graphdbInvalidRepoId'))
      return
    }
    const normalizedUrl = normalizeGraphdbUrlText(targetUrl)
    createController.current?.abort()
    const controller = new AbortController()
    createController.current = controller
    const signal = combinedSignal(controller, pluginSignal)
    setCreating(true)
    setCreateError(undefined)
    setNotice(undefined)
    const trimmedTitle = newRepoTitle.trim()
    void transport.call('modeling.graph.createRepository', {
      repoUrl: normalizedUrl,
      repoId: candidateId,
      ...(trimmedTitle === '' ? {} : { title: trimmedTitle }),
      initializeSchema: initSchema,
    }, signal)
      .then((result) => {
        if (signal.aborted) return
        if (!result.ok) {
          setCreateError(result.error.message)
          return
        }
        const created = result.value
        if (normalizeGraphdbUrlText(repoUrl) !== created.repoUrl) onRepoUrlChange(created.repoUrl)
        onRepoIdChange(created.repoId)
        setManualRepo(false)
        setCreateOpen(false)
        setNewRepoId('')
        setNewRepoTitle('')
        setNotice(t('graphdbCreated') + ' · ' + created.repoId
          + (created.schemaWarning === undefined ? '' : ' (' + created.schemaWarning + ')'))
        runProbe(created.repoUrl)
      })
      .catch((error: unknown) => {
        if (signal.aborted) return
        setCreateError(error instanceof Error ? error.message : t('workflowRequestFailed'))
      })
      .finally(() => {
        if (!signal.aborted) setCreating(false)
      })
  }

  const busy = disabled || creating

  return (
    <div className="modeling-graphdb-picker">
      <div className="modeling-graphdb-grid">
        <div className="modeling-graphdb-field">
          <label htmlFor={urlInputId} className="modeling-scenario-label">
            <span>{t('scenarioRepoUrl')}</span>
            {requiredUrl ? <span className="modeling-scenario-required" aria-hidden="true">*</span> : null}
          </label>
          <div className="modeling-graphdb-row">
            <input
              id={urlInputId}
              type="url"
              value={repoUrl}
              disabled={busy}
              required={requiredUrl}
              placeholder={DEFAULT_GRAPHDB_URL}
              aria-invalid={repoUrl.trim() !== '' && !urlValid}
              onChange={(event) => {
                setNotice(undefined)
                onRepoUrlChange(event.currentTarget.value)
              }}
              onBlur={() => {
                if (urlValid && normalizeGraphdbUrlText(effectiveUrl) !== probe.probedUrl) runProbe(effectiveUrl)
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  runProbe(effectiveUrl)
                }
              }}
            />
            <button
              type="button"
              className="modeling-graphdb-action-btn"
              disabled={busy || !urlValid || probe.status === 'probing'}
              onClick={() => { runProbe(effectiveUrl) }}
            >
              <RefreshIcon size={13} />
              <span>{t('graphdbProbe')}</span>
            </button>
          </div>
          {repoUrl.trim() !== '' && !urlValid ? (
            <p className="modeling-graphdb-hint" data-tone="danger" role="alert">{t('graphdbInvalidUrl')}</p>
          ) : probe.status === 'probing' ? (
            <p className="modeling-graphdb-hint" role="status">
              <span className="modeling-status-dot" aria-hidden="true" />
              <span>{t('graphdbProbing')}</span>
            </p>
          ) : probe.status === 'reachable' ? (
            <p className="modeling-graphdb-hint" data-tone="safe" role="status">
              <CheckCircleIcon size={13} />
              <span>
                {probe.repositories.length === 0
                  ? t('graphdbEmptyRepos')
                  : `${t('graphdbConnected')} · ${String(probe.repositories.length)} ${t('graphdbRepoCount')}`}
              </span>
            </p>
          ) : probe.status === 'unreachable' ? (
            <p className="modeling-graphdb-hint" data-tone="warn" role="status">
              <AlertIcon size={13} />
              <span>{t('graphdbUnreachable')}{probe.error ? ' · ' + probe.error : ''}</span>
            </p>
          ) : null}
        </div>

        <div className="modeling-graphdb-field">
          <label htmlFor={repoControlId} className="modeling-scenario-label">
            <span>{t('scenarioRepoId')}</span>
            {requiredRepo ? <span className="modeling-scenario-required" aria-hidden="true">*</span> : null}
          </label>
          <div className="modeling-graphdb-row">
            {showSelect ? (
              <select
                id={repoControlId}
                value={trimmedRepoId}
                disabled={busy}
                required={requiredRepo}
                onChange={(event) => {
                  setNotice(undefined)
                  onRepoIdChange(event.currentTarget.value)
                }}
              >
                {trimmedRepoId === '' ? <option value="">{t('scenarioChoose')}</option> : null}
                {probe.repositories.map(repo => (
                  <option key={repo.id} value={repo.id}>
                    {repo.id}
                    {repo.title !== '' ? ` — ${repo.title}` : ''}
                    {!repo.writable ? ` (${t('graphdbReadOnlyTag')})` : ''}
                  </option>
                ))}
              </select>
            ) : (
              <input
                id={repoControlId}
                type="text"
                value={repoId}
                disabled={busy}
                required={requiredRepo}
                placeholder="requirement"
                aria-invalid={!repoValid}
                onChange={(event) => {
                  setNotice(undefined)
                  onRepoIdChange(event.currentTarget.value)
                }}
              />
            )}
            {hasDetectedRepos ? (
              <button
                type="button"
                className="modeling-graphdb-action-btn"
                disabled={busy}
                onClick={() => {
                  if (showSelect) {
                    setManualRepo(true)
                  } else {
                    setManualRepo(false)
                    if (!listedInDetected) {
                      const preferred = probe.repositories.find(item => item.writable) ?? probe.repositories[0]
                      if (preferred !== undefined) onRepoIdChange(preferred.id)
                    }
                  }
                }}
              >
                <span>{showSelect ? t('graphdbManualInput') : t('graphdbChooseDetected')}</span>
              </button>
            ) : null}
            <button
              type="button"
              className="modeling-graphdb-action-btn"
              disabled={busy || !urlValid}
              aria-expanded={createOpen}
              onClick={() => {
                setCreateError(undefined)
                setCreateOpen(open => !open)
              }}
            >
              <PlusIcon size={13} />
              <span>{t('graphdbNewRepo')}</span>
            </button>
          </div>
          {!repoValid ? (
            <p className="modeling-graphdb-hint" data-tone="danger" role="alert">{t('graphdbInvalidRepoId')}</p>
          ) : showNotListedHint ? (
            <p className="modeling-graphdb-hint" data-tone="warn">{t('graphdbRepoNotListed')}</p>
          ) : null}
        </div>
      </div>

      {notice === undefined ? null : (
        <p className="modeling-graphdb-hint" data-tone="safe" role="status">
          <CheckCircleIcon size={13} />
          <span>{notice}</span>
        </p>
      )}

      {!createOpen ? null : (
        <div className="modeling-graphdb-create" role="region" aria-label={t('graphdbCreateTitle')}>
          <div className="modeling-graphdb-create-head">
            <strong>{t('graphdbCreateTitle')}</strong>
            <button
              type="button"
              className="modeling-graphdb-close-btn"
              aria-label={t('close')}
              disabled={creating}
              onClick={() => { setCreateOpen(false); setCreateError(undefined) }}
            >
              <CloseIcon size={14} />
            </button>
          </div>
          <div className="modeling-graphdb-create-fields">
            <div className="modeling-graphdb-field">
              <label htmlFor={newRepoInputId} className="modeling-scenario-label">
                <span>{t('graphdbNewRepoId')}</span>
                <span className="modeling-scenario-required" aria-hidden="true">*</span>
              </label>
              <input
                id={newRepoInputId}
                type="text"
                value={newRepoId}
                disabled={creating}
                placeholder="requirement_v2"
                onChange={(event) => { setNewRepoId(event.currentTarget.value); setCreateError(undefined) }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    handleCreateSubmit()
                  }
                }}
              />
            </div>
            <div className="modeling-graphdb-field">
              <label htmlFor={newTitleInputId} className="modeling-scenario-label">
                <span>{t('graphdbNewRepoTitle')}</span>
              </label>
              <input
                id={newTitleInputId}
                type="text"
                value={newRepoTitle}
                disabled={creating}
                onChange={(event) => { setNewRepoTitle(event.currentTarget.value) }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    handleCreateSubmit()
                  }
                }}
              />
            </div>
          </div>
          <label className="modeling-checkbox-label">
            <input
              type="checkbox"
              checked={initSchema}
              disabled={creating}
              onChange={(event) => { setInitSchema(event.currentTarget.checked) }}
            />
            <span>{t('graphdbInitSchema')}</span>
          </label>
          {createError === undefined ? null : (
            <p className="modeling-graphdb-alert" role="alert"><AlertIcon size={13} /><span>{createError}</span></p>
          )}
          <div className="modeling-graphdb-create-actions">
            <button
              type="button"
              className="modeling-graphdb-action-btn"
              disabled={creating}
              onClick={() => { setCreateOpen(false); setCreateError(undefined) }}
            >
              {t('cancel')}
            </button>
            <button
              type="button"
              className="modeling-graphdb-primary-btn"
              disabled={creating || !isValidGraphdbRepoId(newRepoId) || !urlValid}
              onClick={handleCreateSubmit}
            >
              {creating ? t('graphdbCreating') : t('graphdbCreateSubmit')}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
