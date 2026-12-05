/** Renders a standard workflow call with live and frozen transcript projections. */
import type { ToolCallViewProps } from '@deepseek-ai/dsh-client-ui-tool/client'
import {
  buildModelingResourceUri, workflowRunSummarySchema,
} from '@modeling/dsh-modeling-protocol'
import type { RunId, WorkflowRunCheckpoint, WorkflowRunSummary } from '@modeling/dsh-modeling-protocol'
import { useEffect, useState } from 'react'

import type { ModelingClientTransport } from '../transport/client.ts'
import type { Locale } from '../workflow-copy.ts'
import { BatchProgressTable } from './BatchProgressTable.tsx'

type ResultBlock = Pick<Extract<ToolCallViewProps, { phase: 'result' }>['block'], 'content' | 'isError' | 'error'>
type ViewPhase = { readonly phase: 'preparing' | 'start' } | { readonly phase: 'result'; readonly block: ResultBlock }
type ModelingWorkflowToolViewProps = ViewPhase & {
  readonly sessionId: string
  readonly callId: string
  readonly openFile: ToolCallViewProps['openFile']
  readonly useResource: ToolCallViewProps['useResource']
  readonly transport: ModelingClientTransport
  readonly t: Locale
  readonly openChild: (childSessionId: string, parentSessionId: string) => void
}

function frozenResult(props: ViewPhase): WorkflowRunSummary | undefined {
  if (props.phase !== 'result') return undefined
  for (const block of props.block.content) {
    if (block.type !== 'text') continue
    try {
      const result = workflowRunSummarySchema.safeParse(JSON.parse(block.text))
      if (result.success) return result.data
    } catch (_error) {
      // Other text blocks in a native tool failure are free-form diagnostics.
    }
  }
  return undefined
}

function useRun(
  transport: ModelingClientTransport, phase: ViewPhase['phase'], sessionId: string, callId: string, id?: RunId,
) {
  const [loaded, setLoaded] = useState<WorkflowRunCheckpoint>()
  useEffect(() => {
    if (phase === 'preparing') return undefined
    const control = new AbortController()
    const { signal } = control
    const load = async () => {
      if (id !== undefined && phase === 'result') {
        const result = await transport.call('modeling.workflows.getRunDetail', { runId: id }, signal)
        if (result.ok && !signal.aborted) setLoaded(result.value)
        return
      }
      while (!signal.aborted) {
        const result = await transport.call('modeling.workflows.findRun', { sessionId, parentToolCallId: callId }, signal)
        signal.throwIfAborted()
        if (result.ok && result.value !== null) {
          setLoaded(result.value)
          return
        }
        if (phase === 'result') return
        await new Promise<void>((resolve) => {
          const done = () => {
            clearTimeout(timer)
            signal.removeEventListener('abort', done)
            resolve()
          }
          const timer = setTimeout(done, 500)
          signal.addEventListener('abort', done, { once: true })
        })
      }
    }
    void load().catch(() => {
      // Frozen transcript results remain usable when the Host is unavailable.
    })
    return () => { control.abort() }
  }, [transport, phase, sessionId, callId, id])
  return loaded?.sessionId === sessionId && loaded.parentToolCallId === callId ? loaded : undefined
}

/**
 * Shows progress, replayable collaboration, and artifact links for one tool invocation.
 * @param props - Harness owner currency and modeling transport.
 * @returns workflow transcript card.
 */
export function ModelingWorkflowToolView(props: ModelingWorkflowToolViewProps) {
  const { callId, phase, sessionId, transport, t, openFile, openChild } = props
  const frozen = frozenResult(props)
  const loaded = useRun(transport, phase, sessionId, callId, frozen?.runId)
  const runId = loaded?.runId ?? frozen?.runId
  const live = props.useResource<'modeling'>(runId === undefined ? '' : buildModelingResourceUri({ kind: 'workflow-run', runId }))
  const [collaboration, setCollaboration] = useState(false)
  const [retrying, setRetrying] = useState(false)
  const [error, setError] = useState<string>()
  const run = live.value ?? loaded
  const status = run?.status ?? frozen?.outcome
  const stageEntries = run === undefined ? frozen?.stageSummary ?? [] : Object.entries(run.stages).map(
    ([stagePath, stage]) => ({ stagePath, status: stage.status }),
  )
  const gates = run?.gateResults ?? frozen?.gateSummary ?? []
  const files = run?.deliverables ?? frozen?.deliverables ?? []
  const done = stageEntries.filter(stage => stage.status === 'succeeded').length

  const retry = (stagePath: string, itemKey: string) => {
    if (runId === undefined || retrying) return
    setRetrying(true)
    setError(undefined)
    const request = async () => {
      try {
        const result = await transport.call('modeling.workflows.retryBatchItem', { runId, stagePath, itemKey })
        if (!result.ok) setError(result.error.message)
      } catch (_error) {
        setError(t('workflowRequestFailed'))
      } finally {
        setRetrying(false)
      }
    }
    void request().catch(() => { setError(t('workflowRequestFailed')) })
  }
  const inspectChild = (child: string) => {
    try {
      openChild(child, sessionId)
    } catch (_error) {
      setError(t('workflowChildUnavailable'))
    }
  }

  if (phase === 'preparing') return <p className="modeling-workflow-preparing" role="status">{t('workflowPreparing')}</p>
  return (
    <section className="modeling-workflow-card" aria-label={t('workflowTitle')}>
      <header className="modeling-workflow-heading">
        <strong>{run?.workflowName ?? frozen?.workflowName ?? t('workflowTitle')}</strong>
        <span role="status">{status === undefined ? t('workflowPreparing') : t(`workflow-${status}`)}</span>
      </header>
      {props.phase === 'result' && props.block.isError && run === undefined
        ? <p role="alert">{props.block.error?.reason ?? t('workflowRequestFailed')}</p> : null}
      {stageEntries.length > 0 && (status === 'running' || status === 'awaiting-hitl')
        ? <progress aria-label={t('workflowStatus')} value={done} max={stageEntries.length} /> : null}
      {stageEntries.length > 0 ? (
        <div className="modeling-workflow-actions">
          <button type="button" aria-pressed={!collaboration} onClick={() => { setCollaboration(false) }}>{t('workflowFocus')}</button>
          <button type="button" aria-pressed={collaboration} onClick={() => { setCollaboration(true) }}>{t('workflowCollaborate')}</button>
        </div>
      ) : null}
      {files.length === 0 ? null : (
        <div className="modeling-workflow-actions" aria-label={t('workflowArtifacts')}>
          {files.map(path => <button type="button" key={path} onClick={() => { openFile(path) }}>{path}</button>)}
        </div>
      )}
      {gates.length === 0 ? null : (
        <details open={gates.some(gate => !gate.passed)}>
          <summary>{t('workflowGates')}</summary>
          <ul>{gates.map((gate, index) => <li key={`${gate.stagePath}-${index}`}>
            {gate.stagePath} · {t(gate.passed ? 'workflow-succeeded' : 'workflow-blocked')}
          </li>)}</ul>
        </details>
      )}
      {run === undefined ? null : <BatchProgressTable run={run} t={t} onRetry={retry} />}
      {error === undefined ? null : <p role="alert">{error}</p>}
      {collaboration ? (
        <div className="modeling-workflow-trace">
          {stageEntries.map(stage => (
            <details key={stage.stagePath} open>
              <summary>{stage.stagePath} · {t(`workflow-${stage.status}`)}</summary>
              {run?.dialogueTurns.filter(turn => turn.stagePath === stage.stagePath).map(turn => (
                <div key={turn.seq} className="modeling-workflow-turn">
                  <strong>{t(`workflow-${turn.speechAct}`)} · {turn.fromRole} → {turn.toRole}</strong>
                  <p>{turn.summary}</p>
                  {turn.childSessionId === undefined ? null : (
                    <button type="button" onClick={() => { if (turn.childSessionId !== undefined) inspectChild(turn.childSessionId) }}>
                      {t('workflowOpenChild')}
                    </button>
                  )}
                </div>
              ))}
            </details>
          ))}
        </div>
      ) : null}
    </section>
  )
}
