/** Displays independently retryable workflow batch items. */
import type { WorkflowRunCheckpoint } from '@modeling/dsh-modeling-protocol'
import type { Locale } from '../workflow-copy.ts'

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
  return batches.map(([stagePath, stage]) => (
    <details key={stagePath} open className="modeling-workflow-batch">
      <summary>{t('workflowBatch')} · {stagePath}</summary>
      <table>
        <thead><tr><th scope="col">{t('workflowItem')}</th><th scope="col">{t('workflowStatus')}</th><th scope="col">{t('workflowAttempts')}</th><th scope="col">{t('workflowAction')}</th></tr></thead>
        <tbody>{Object.entries(stage.batchItems ?? {}).map(([key, item]) => (
          <tr key={key}>
            <td>{key}</td><td>{t(`workflow-${item.status}`)}</td><td>{item.attempts}</td>
            <td>{settled && (item.status === 'failed' || item.status === 'blocked')
              ? <button type="button" onClick={() => { onRetry(stagePath, key) }}>{t('workflowRetry')}</button> : null}</td>
          </tr>
        ))}</tbody>
      </table>
    </details>
  ))
}
