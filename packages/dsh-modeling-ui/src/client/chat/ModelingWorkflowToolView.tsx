/** Renders a standard workflow call with live and frozen transcript projections. */
import { FileTypeIcon } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ToolCallViewProps } from '@deepseek-ai/dsh-client-ui-tool/client'
import {
  buildModelingResourceUri, workflowRunSummarySchema,
} from '@modeling/dsh-modeling-protocol'
import type { RunId, WorkflowRunCheckpoint, WorkflowRunSummary } from '@modeling/dsh-modeling-protocol'
import { useEffect, useState } from 'react'

import { AlertIcon, ChevronIcon, DetailsIcon, GraphIcon, WorkflowIcon } from '../skills/SkillIcons.tsx'
import type { ModelingClientTransport } from '../transport/client.ts'
import type { Locale } from '../workflow-copy.ts'
import { BatchProgressTable } from './BatchProgressTable.tsx'

const statusTones = {
  pending: undefined,
  running: 'accent',
  'awaiting-hitl': 'warn',
  succeeded: 'safe',
  failed: 'danger',
  blocked: 'danger',
  cancelled: undefined,
} as const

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
  readonly openTopology: (address: string) => void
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
  const { callId, phase, sessionId, transport, t, openFile, openChild, openTopology } = props
  const frozen = frozenResult(props)
  const loaded = useRun(transport, phase, sessionId, callId, frozen?.runId)
  const runId = loaded?.runId ?? frozen?.runId
  const address = runId === undefined ? '' : buildModelingResourceUri({ kind: 'workflow-run', runId })
  const live = props.useResource<'modeling'>(address)
  const [collaboration, setCollaboration] = useState(false)
  const [retrying, setRetrying] = useState(false)
  const [error, setError] = useState<string>()
  const run = live.value && 'runId' in live.value ? live.value : loaded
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

  if (phase === 'preparing') {
    return (
      <p className="modeling-workflow-preparing" role="status">
        <span className="modeling-status-dot" aria-hidden="true" />
        <span>{t('workflowPreparing')}</span>
      </p>
    )
  }
  const version = run?.workflowVersion ?? frozen?.workflowVersion
  const statusTone = status === undefined ? undefined : statusTones[status]
  return (
    <section className="modeling-workflow-card" data-status={status ?? 'pending'} aria-label={t('workflowTitle')}>
      <header className="modeling-workflow-heading">
        <div className="modeling-workflow-title">
          <WorkflowIcon size={15} className="modeling-workflow-icon" />
          <strong>{run?.workflowName ?? frozen?.workflowName ?? t('workflowTitle')}</strong>
          {version === undefined ? null : <code className="modeling-workflow-version">v{version}</code>}
        </div>
        <span className="modeling-badge" data-tone={statusTone} role="status">
          {status === 'running' ? <span className="modeling-status-dot" aria-hidden="true" /> : null}
          <span>{status === undefined ? t('workflowPreparing') : t(`workflow-${status}`)}</span>
        </span>
      </header>
      {props.phase === 'result' && props.block.isError && run === undefined ? (
        <p className="modeling-workflow-alert" role="alert">
          <AlertIcon size={14} />
          <span>{props.block.error?.reason ?? t('workflowRequestFailed')}</span>
        </p>
      ) : null}
      {stageEntries.length > 0 && (status === 'running' || status === 'awaiting-hitl') ? (
        <div className="modeling-workflow-progress-row">
          <progress className="modeling-workflow-progress" aria-label={t('workflowStatus')} value={done} max={stageEntries.length} />
          <span className="modeling-workflow-progress-count" aria-hidden="true">{done}/{stageEntries.length}</span>
        </div>
      ) : null}
      {stageEntries.length > 0 || address !== '' ? (
        <div className="modeling-workflow-controls">
          {stageEntries.length > 0 ? (
            <div className="modeling-workflow-switch" role="group" aria-label={t('workflowTitle')}>
              <button type="button" aria-pressed={!collaboration} onClick={() => { setCollaboration(false) }}>
                <DetailsIcon size={13} />
                <span>{t('workflowFocus')}</span>
              </button>
              <button type="button" aria-pressed={collaboration} onClick={() => { setCollaboration(true) }}>
                <GraphIcon size={13} />
                <span>{t('workflowCollaborate')}</span>
              </button>
            </div>
          ) : null}
          {address !== '' ? (
            <button type="button" className="modeling-workflow-topo-btn" onClick={() => {
              try { openTopology(address) } catch (_error) { setError(t('workflowRequestFailed')) }
            }}>
              <GraphIcon size={13} />
              <span>{t('studioOpenTopo')}</span>
            </button>
          ) : null}
        </div>
      ) : null}
      {files.length === 0 ? null : (
        <div className="modeling-workflow-artifacts" aria-label={t('workflowArtifacts')}>
          {files.map(path => (
            <button type="button" key={path} className="modeling-workflow-artifact" onClick={() => { openFile(path) }}>
              <FileTypeIcon path={path} size={14} />
              <span>{path}</span>
            </button>
          ))}
        </div>
      )}
      {gates.length === 0 ? null : (
        <details className="modeling-workflow-section" open={gates.some(gate => !gate.passed)}>
          <summary>
            <ChevronIcon size={13} className="modeling-summary-chevron" />
            <span>{t('workflowGates')}</span>
            <span className="modeling-tree-count" aria-hidden="true">{gates.length}</span>
          </summary>
          <ul className="modeling-workflow-gate-list">
            {gates.map((gate, index) => (
              <li key={`${gate.stagePath}-${index}`} className="modeling-workflow-gate-row" data-passed={gate.passed}>
                <span className="modeling-workflow-gate-dot" aria-hidden="true" />
                <span>{gate.stagePath} · {t(gate.passed ? 'workflow-succeeded' : 'workflow-blocked')}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
      {run === undefined ? null : <BatchProgressTable run={run} t={t} onRetry={retry} />}
      {error === undefined ? null : (
        <p className="modeling-workflow-alert" role="alert"><AlertIcon size={14} /><span>{error}</span></p>
      )}
      {collaboration ? (
        <div className="modeling-workflow-trace">
          {stageEntries.map(stage => (
            <details key={stage.stagePath} className="modeling-workflow-stage" data-status={stage.status} open>
              <summary>
                <ChevronIcon size={13} className="modeling-summary-chevron" />
                <span className="modeling-workflow-stage-dot" aria-hidden="true" />
                <span>{stage.stagePath} · {t(`workflow-${stage.status}`)}</span>
              </summary>
              <div className="modeling-workflow-turns">
                {run?.dialogueTurns.filter(turn => turn.stagePath === stage.stagePath).map(turn => (
                  <div key={turn.seq} className="modeling-workflow-turn" data-act={turn.speechAct}>
                    <div className="modeling-workflow-turn-head">
                      <strong>{t(`workflow-${turn.speechAct}`)} · {turn.fromRole} → {turn.toRole}</strong>
                      {turn.childSessionId === undefined ? null : (
                        <button type="button" className="modeling-workflow-child-btn"
                          onClick={() => { if (turn.childSessionId !== undefined) inspectChild(turn.childSessionId) }}>
                          {t('workflowOpenChild')}
                        </button>
                      )}
                    </div>
                    <p>{turn.summary}</p>
                  </div>
                ))}
              </div>
            </details>
          ))}
        </div>
      ) : null}
    </section>
  )
}
