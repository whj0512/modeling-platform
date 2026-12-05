/** Displays independently retryable workflow batch items. */
import type { WorkflowRunCheckpoint } from '@modeling/dsh-modeling-protocol'

import { ChevronIcon } from '../skills/SkillIcons.tsx'
import type { Locale } from '../workflow-copy.ts'

const batchStatusTones = {
  pending: undefined,
  running: 'accent',
  'awaiting-hitl': 'warn',
  succeeded: 'safe',
  failed: 'danger',
  blocked: 'danger',
  cancelled: undefined,
} as const

interface BatchProgressTableProps {
  readonly run: WorkflowRunCheckpoint
  readonly t: Locale
  readonly onRetry: (stagePath: string, itemKey: string) => void
}

/**
 * Displays harvested batch item state and admissible retry controls.
 * @param props - run, translator and retry callback.
 * @returns the batch progress or an empty view.
 */
export function BatchProgressTable({ run, t, onRetry }: BatchProgressTableProps) {
  const batches = Object.entries(run.stages).filter(([, stage]) => stage.batchItems !== undefined)
  const settled = run.status === 'failed' || run.status === 'blocked' || run.status === 'cancelled'
  return batches.map(([stagePath, stage]) => {
    const entries = Object.entries(stage.batchItems ?? {})
    return (
      <details key={stagePath} open className="modeling-workflow-section modeling-workflow-batch">
        <summary>
          <ChevronIcon size={13} className="modeling-summary-chevron" />
          <span>{t('workflowBatch')} · {stagePath}</span>
          <span className="modeling-tree-count" aria-hidden="true">{entries.length}</span>
        </summary>
        <div className="modeling-workflow-table-wrap">
          <table>
            <thead>
              <tr>
                <th scope="col">{t('workflowItem')}</th>
                <th scope="col">{t('workflowStatus')}</th>
                <th scope="col">{t('workflowAttempts')}</th>
                <th scope="col">{t('workflowAction')}</th>
              </tr>
            </thead>
            <tbody>{entries.map(([key, item]) => (
              <tr key={key}>
                <td><code>{key}</code></td>
                <td><span className="modeling-badge" data-tone={batchStatusTones[item.status]}>{t(`workflow-${item.status}`)}</span></td>
                <td className="modeling-workflow-num">{item.attempts}</td>
                <td>{settled && (item.status === 'failed' || item.status === 'blocked')
                  ? <button type="button" className="modeling-workflow-retry-btn"
                    onClick={() => { onRetry(stagePath, key) }}>{t('workflowRetry')}</button> : null}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      </details>
    )
  })
}
