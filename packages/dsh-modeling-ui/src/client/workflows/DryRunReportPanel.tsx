/** Presents static Host diagnostics and navigates to their originating graph stage. */
import type { WorkflowDiagnostic } from '@modeling/dsh-modeling-protocol'

import { AlertIcon, CheckCircleIcon } from '../skills/SkillIcons.tsx'
import type { Locale } from '../workflow-copy.ts'

interface DryRunReportPanelProps {
  readonly issues: readonly WorkflowDiagnostic[]
  readonly t: Locale
  readonly onClose: () => void
  readonly onFocus: (path: readonly string[]) => void
}

/** @param props - current Host diagnostics. @returns a keyboard-accessible issue list. */
export function DryRunReportPanel({ issues, t, onClose, onFocus }: DryRunReportPanelProps) {
  const errorCount = issues.filter(issue => issue.severity === 'error').length
  const warningCount = issues.length - errorCount
  return <section className="modeling-studio-report" aria-label={t('studioReport')}>
    <header>
      <div className="modeling-studio-report-title">
        <h3>{t('studioReport')}</h3>
        {errorCount > 0 && <span className="modeling-badge" data-tone="danger">{t('studioError')} · {errorCount}</span>}
        {warningCount > 0 && <span className="modeling-badge" data-tone="warn">{t('studioWarning')} · {warningCount}</span>}
      </div>
      <button type="button" onClick={onClose}>{t('studioClose')}</button>
    </header>
    {issues.length === 0 ? <p className="modeling-studio-status" data-tone="safe">
      <CheckCircleIcon size={14} />
      <span>{t('studioNoIssues')}</span>
    </p> : <ul>{issues.map((issue, index) =>
      <li key={index} data-severity={issue.severity}><button type="button" onClick={() => { onFocus(issue.nodePath ?? issue.path) }}>
        <strong><AlertIcon size={13} /><span>{t(issue.severity === 'error' ? 'studioError' : 'studioWarning')} · {issue.message}</span></strong>
        <small>{issue.path.join(' → ')}</small></button></li>)}</ul>}
  </section>
}
