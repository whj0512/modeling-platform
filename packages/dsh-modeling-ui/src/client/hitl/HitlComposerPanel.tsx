/** Root Session composer takeover for itemization and exact GraphDB authorization. */
import { FileTypeIcon } from '@deepseek-ai/dsh-client-ui-primitives'
import type { SessionPendingHitl } from '@modeling/dsh-modeling-protocol'
import { useState } from 'react'

import { AlertIcon, DetailsIcon, LockIcon } from '../skills/SkillIcons.tsx'
import type { ModelingClientTransport } from '../transport/client.ts'
import type { Locale } from '../workflow-copy.ts'

interface HitlComposerPanelProps {
  readonly matched: SessionPendingHitl
  readonly transport: ModelingClientTransport
  readonly t: Locale
  readonly inspectPath: (path: string) => void
}

/**
 * Presents a durable human decision and sends it to the owning workflow invocation.
 * @param props - pending decision and supported UI actions.
 * @returns Root Session approval panel.
 */
export function HitlComposerPanel({ matched, transport, t, inspectPath }: HitlComposerPanelProps) {
  const { request, runId } = matched
  const scope = request.scopeDetail
  const [checked, setChecked] = useState(false)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const decision = (value: 'approved' | 'rejected') => {
    setBusy(true)
    setError(undefined)
    const submit = async () => {
      try {
        const result = await transport.call('modeling.workflows.resolveHitl', {
          runId, gateId: request.gateId, decision: value, ...(value === 'approved' ? { confirmedScope: scope } : {}),
          ...(note.trim() === '' ? {} : { note: note.trim() }),
        })
        if (!result.ok) {
          setError(result.error.message)
          setBusy(false)
        }
      } catch (_error) {
        setError(t('workflowRequestFailed'))
        setBusy(false)
      }
    }
    void submit().catch(() => { setBusy(false) })
  }
  return (
    <section className="modeling-workflow-card modeling-workflow-composer" data-kind={scope.kind} aria-label={t('workflowHuman')}>
      <header className="modeling-workflow-composer-head">
        <div className="modeling-workflow-title">
          {scope.kind === 'graphdb-auth'
            ? <LockIcon size={15} className="modeling-workflow-icon-warn" />
            : <DetailsIcon size={15} className="modeling-workflow-icon" />}
          <h3>{t(scope.kind === 'graphdb-auth' ? 'workflowAuthorize' : 'workflowHuman')}</h3>
        </div>
        <code className="modeling-workflow-version">{request.stagePath}</code>
      </header>
      <div className="modeling-workflow-composer-body">
        {scope.kind === 'graphdb-auth' ? (
          <>
            <dl className="modeling-workflow-scope-grid">
              <div className="modeling-workflow-scope-row">
                <dt>{t('scenarioRepoUrl')}</dt>
                <dd><code className="modeling-code-pill">{scope.scope.repoUrl}</code></dd>
              </div>
              <div className="modeling-workflow-scope-row">
                <dt>{t('scenarioRepoId')}</dt>
                <dd><code className="modeling-code-pill">{scope.scope.repoId}</code></dd>
              </div>
              <div className="modeling-workflow-scope-row">
                <dt>{t('workflowAllowed')}</dt>
                <dd><span className="modeling-badge" data-tone="safe">
                  {scope.scope.allowedOps.map(op => t(`workflow-${op}`)).join(' · ')}
                </span></dd>
              </div>
              <div className="modeling-workflow-scope-row">
                <dt>{t('workflowForbidden')}</dt>
                <dd><span className="modeling-badge" data-tone="danger">
                  {scope.scope.forbiddenOps.map(op => t(`workflow-${op}`)).join(' · ')}
                </span></dd>
              </div>
            </dl>
            <div className="modeling-workflow-confirm-box">
              <label className="modeling-checkbox-label">
                <input type="checkbox" checked={checked} onChange={(event) => { setChecked(event.currentTarget.checked) }} />
                <span>{t('scenarioConfirm')}</span>
              </label>
            </div>
          </>
        ) : (
          <div className="modeling-workflow-review-box">
            <p>{scope.summary}</p>
            {scope.artifactPath === undefined ? null : (
              <button type="button" className="modeling-workflow-artifact" onClick={() => {
                try {
                  if (scope.artifactPath !== undefined) inspectPath(scope.artifactPath)
                } catch (_error) {
                  setError(t('workflowRequestFailed'))
                }
              }}>
                <FileTypeIcon path={scope.artifactPath} size={14} />
                <span>{t('workflowReviewArtifact')} · {scope.artifactPath}</span>
              </button>
            )}
          </div>
        )}
        <label className="modeling-workflow-note">
          <span>{t('workflowNote')}</span>
          <textarea value={note} onChange={(event) => { setNote(event.currentTarget.value) }} rows={2} maxLength={2000} />
        </label>
        {error === undefined ? null : (
          <p className="modeling-workflow-alert" role="alert"><AlertIcon size={14} /><span>{error}</span></p>
        )}
      </div>
      <footer className="modeling-workflow-composer-footer">
        <button type="button" className="modeling-workflow-reject-btn" disabled={busy}
          onClick={() => { decision('rejected') }}>{t('workflowReject')}</button>
        <button type="button" className="modeling-workflow-approve-btn" disabled={busy || (scope.kind === 'graphdb-auth' && !checked)}
          onClick={() => { decision('approved') }}>{t('workflowApprove')}</button>
      </footer>
    </section>
  )
}
