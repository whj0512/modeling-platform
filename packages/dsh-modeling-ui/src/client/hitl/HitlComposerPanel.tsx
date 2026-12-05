/** Root Session composer takeover for itemization and exact GraphDB authorization. */
import type { SessionPendingHitl } from '@modeling/dsh-modeling-protocol'
import { useState } from 'react'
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
    <section className="modeling-workflow-card modeling-workflow-composer" aria-label={t('workflowHuman')}>
      <h3>{t(scope.kind === 'graphdb-auth' ? 'workflowAuthorize' : 'workflowHuman')}</h3>
      {scope.kind === 'graphdb-auth' ? (
        <>
          <dl>
            <dt>{t('scenarioRepoUrl')}</dt><dd>{scope.scope.repoUrl}</dd>
            <dt>{t('scenarioRepoId')}</dt><dd>{scope.scope.repoId}</dd>
            <dt>{t('workflowAllowed')}</dt><dd>{scope.scope.allowedOps.map(op => t(`workflow-${op}`)).join(' · ')}</dd>
            <dt>{t('workflowForbidden')}</dt><dd>{scope.scope.forbiddenOps.map(op => t(`workflow-${op}`)).join(' · ')}</dd>
          </dl>
          <label><input type="checkbox" checked={checked} onChange={(event) => { setChecked(event.currentTarget.checked) }} /> {t('scenarioConfirm')}</label>
        </>
      ) : (
        <>
          <p>{scope.summary}</p>
          {scope.artifactPath === undefined ? null : <button type="button" onClick={() => {
            try {
              if (scope.artifactPath !== undefined) inspectPath(scope.artifactPath)
            } catch (_error) {
              setError(t('workflowRequestFailed'))
            }
          }}>{t('workflowReviewArtifact')} · {scope.artifactPath}</button>}
        </>
      )}
      <label className="modeling-workflow-note">{t('workflowNote')}
        <textarea value={note} onChange={(event) => { setNote(event.currentTarget.value) }} rows={2} maxLength={2000} />
      </label>
      {error === undefined ? null : <p role="alert">{error}</p>}
      <footer className="modeling-workflow-actions">
        <button type="button" disabled={busy} onClick={() => { decision('rejected') }}>{t('workflowReject')}</button>
        <button type="button" disabled={busy || (scope.kind === 'graphdb-auth' && !checked)}
          onClick={() => { decision('approved') }}>{t('workflowApprove')}</button>
      </footer>
    </section>
  )
}
