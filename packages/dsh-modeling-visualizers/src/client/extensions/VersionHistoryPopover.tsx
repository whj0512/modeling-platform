/** Displays workspace versions and executes explicitly scoped snapshot actions. */
import { useEffect, useId, useRef, useState } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { ModelingClientTransport } from '@modeling/dsh-modeling-ui/client/transport'
import { buildModelingResourceUri, relativePathSchema } from '@modeling/dsh-modeling-protocol'
import type { ModelingProjectRecord, ProjectBaseline, ProjectSnapshotManifest, Result, SnapshotDiffResult, SnapshotId, SnapshotScope } from '@modeling/dsh-modeling-protocol'

type VersionHistoryPopoverProps = PropsLocale<'modelingFiles'> & {
  readonly workspaceRoot: string
  readonly sessionId: string
  readonly transport: ModelingClientTransport
  readonly openDiff?: (uri: string) => void
  readonly pluginSignal: AbortSignal
}

interface History {
  readonly project: ModelingProjectRecord
  readonly baselines: readonly ProjectBaseline[]
  readonly snapshots: readonly ProjectSnapshotManifest[]
}

function value<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(result.error.message)
  return result.value
}

const snapshotTime = new Intl.DateTimeFormat(undefined, {
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3,
})

function snapshotScope(dir: string): SnapshotScope {
  return dir === '' ? { kind: 'project' } : { kind: 'feature', featureDir: relativePathSchema.parse(dir) }
}

/**
 * Shows baseline and snapshot history, with manual capture, textual comparison and feature rollback.
 * @param props - workspace identity, lifecycle, translation and typed transport.
 * @returns the workspace history controls and selected version details.
 */
export function VersionHistoryPopover({ workspaceRoot, sessionId, transport, pluginSignal, t, openDiff }: VersionHistoryPopoverProps) {
  const [history, setHistory] = useState<History>()
  const [feature, setFeature] = useState('')
  const [left, setLeft] = useState('')
  const [right, setRight] = useState('')
  const [restore, setRestore] = useState('')
  const [confirm, setConfirm] = useState(false)
  const [diff, setDiff] = useState<SnapshotDiffResult>()
  const [document, setDocument] = useState<SnapshotDiffResult['document']>()
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const lifecycle = useRef<AbortSignal | undefined>(undefined)
  const featureOptionsId = useId()

  useEffect(() => {
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, pluginSignal])
    lifecycle.current = signal
    async function load() {
      const project = value(await transport.call('modeling.projects.resolveByWorkspace', { workspaceRoot }, signal))
      const [baselines, snapshots] = await Promise.all([
        transport.call('modeling.projects.listBaselines', { projectId: project.projectId }, signal),
        transport.call('modeling.projects.listSnapshots', { projectId: project.projectId }, signal),
      ])
      if (!signal.aborted) setHistory({ project, baselines: value(baselines), snapshots: value(snapshots) })
    }
    void load().catch((error: unknown) => {
      if (!signal.aborted) setMessage(error instanceof Error ? error.message : '')
    })
    return () => { controller.abort() }
  }, [workspaceRoot, transport, pluginSignal])

  function run(action: (signal: AbortSignal) => Promise<void>): void {
    const signal = lifecycle.current
    if (signal === undefined || signal.aborted || busy) return
    setBusy(true)
    setMessage('')
    void action(signal).then(() => {
      if (!signal.aborted) setBusy(false)
    }).catch((error: unknown) => {
      if (signal.aborted) return
      setBusy(false)
      setMessage(error instanceof Error ? t('error') + ' ' + error.message : t('error'))
    })
  }

  if (history === undefined) return <p role="status">{message || t('loading')}</p>
  const { project, baselines, snapshots } = history
  const { projectId } = project
  const id = (raw: string): SnapshotId | undefined => snapshots.find(snapshot => snapshot.snapshotId === raw)?.snapshotId
  const leftId = id(left)
  const rightId = id(right)
  const restoreId = id(restore)
  const validFeature = relativePathSchema.safeParse(feature.trim()).success
  const featureDirs = [...new Set(snapshots.flatMap(snapshot => Object.keys(snapshot.files)
    .filter(path => path.includes('/')).map(path => path.split('/')[0])))].filter(dir => dir !== undefined && dir !== 'output').sort()
  const snapshotsOptions = snapshots.map(item => <option key={item.snapshotId} value={item.snapshotId}>
    {snapshotTime.format(new Date(item.createdAt))} · {t(item.trigger)} · {item.scope.kind === 'feature' ? item.scope.featureDir : t('project')}
  </option>)

  async function reload(signal: AbortSignal) {
    const next = value(await transport.call('modeling.projects.listSnapshots', { projectId }, signal))
    if (!signal.aborted) setHistory(current => current === undefined ? undefined : { ...current, snapshots: next })
  }

  function compare(relPath?: string) {
    if (leftId === undefined || rightId === undefined) return
    run(async (signal) => {
      const result = value(await transport.call('modeling.projects.diffSnapshots', {
        projectId, leftId, rightId, ...(relPath === undefined ? {} : { relPath }),
      }, signal))
      if (signal.aborted) return
      if (relPath === undefined) {
        setDiff(result)
        setDocument(undefined)
      } else {
        setDocument(result.document)
      }
    })
  }

  function changeComparison() {
    setDiff(undefined)
    setDocument(undefined)
  }

  return <div className="modeling-file-history">
    <section>
      <h3>{t('baselines')}</h3>
      {baselines.length === 0 ? <p>{t('noBaselines')}</p> : <ul className="modeling-file-timeline">
        {baselines.map(baseline => <li key={baseline.baselineId}>
          <strong>{baseline.baselineId}</strong>
          <span>{t(baseline.baselineId === project.activeBaselineId ? 'active' : baseline.lockedAt === undefined ? 'draft' : 'archived')}</span>
          <time dateTime={baseline.createdAt}>{new Date(baseline.createdAt).toLocaleString()}</time>
        </li>)}
      </ul>}
    </section>
    <form className="modeling-file-form" onSubmit={(event) => {
      event.preventDefault()
      run(async (signal) => {
        value(await transport.call('modeling.projects.createSnapshot', {
          projectId, trigger: 'manual', scope: snapshotScope(feature.trim()),
        }, signal))
        await reload(signal)
        if (!signal.aborted) setMessage(t('saved'))
      })
    }}>
      <label>{t('featureDir')}
        <input value={feature} list={featureOptionsId} placeholder={t('featureHint')}
          onChange={(event) => { setFeature(event.currentTarget.value); setConfirm(false) }} />
      </label>
      <datalist id={featureOptionsId}>{featureDirs.map(dir => <option key={dir} value={dir} />)}</datalist>
      <button type="submit" disabled={busy || (feature.trim() !== '' && !validFeature)}>{t('create')}</button>
    </form>
    <section>
      <h3>{t('history')}</h3>
      {snapshots.length === 0 ? <p>{t('none')}</p> : <ol className="modeling-file-timeline">
        {snapshots.map(snapshot => <li key={snapshot.snapshotId}>
          <strong>{t(snapshot.trigger)}</strong><span>{snapshot.scope.kind === 'feature' ? snapshot.scope.featureDir : t('project')}</span>
          <time dateTime={snapshot.createdAt}>{snapshotTime.format(new Date(snapshot.createdAt))}</time>
        </li>)}
      </ol>}
    </section>
    {snapshots.length > 0 ? <>
      <div className="modeling-file-form">
        <label>{t('left')}<select value={left} disabled={busy} onChange={(event) => { setLeft(event.currentTarget.value); changeComparison() }}>
          <option value="">{t('choose')}</option>{snapshotsOptions}
        </select></label>
        <label>{t('right')}<select value={right} disabled={busy} onChange={(event) => { setRight(event.currentTarget.value); changeComparison() }}>
          <option value="">{t('choose')}</option>{snapshotsOptions}
        </select></label>
        <button type="button" disabled={busy || leftId === undefined || rightId === undefined || leftId === rightId} onClick={() => { compare() }}>{t('compare')}</button>
        {openDiff && leftId && rightId && leftId !== rightId && (['text', 'chunks'] as const).map(mode =>
          <button key={mode} type="button" disabled={busy} onClick={() => { openDiff(buildModelingResourceUri({
            kind: 'diff', projectId, left: leftId, right: rightId, mode,
          })) }}>{t(mode === 'text' ? 'dslDiff' : 'chunkDiff')}</button>)}
      </div>
      {diff === undefined ? null : <section aria-label={t('changes')}>
        {diff.added.length + diff.removed.length + diff.modified.length === 0 ? <p>{t('noChanges')}</p> :
          <ul className="modeling-file-diff">
            {(['added', 'removed', 'modified'] as const).flatMap(kind => diff[kind].map(path =>
              <li key={path}><button type="button" disabled={busy} onClick={() => { compare(path) }}>{t(kind)} · {path}</button></li>,
            ))}
          </ul>}
        {document === undefined ? null : <pre>{document.unified ?? t('textUnavailable')}</pre>}
      </section>}
      <div className="modeling-file-form">
        <label>{t('rollbackTo')}<select value={restore} disabled={busy} onChange={(event) => { setRestore(event.currentTarget.value); setConfirm(false) }}>
          <option value="">{t('choose')}</option>{snapshotsOptions}
        </select></label>
        <label>{t('rollbackFeatureDir')}<input value={feature} list={featureOptionsId}
          onChange={(event) => { setFeature(event.currentTarget.value); setConfirm(false) }} /></label>
        {confirm && restoreId !== undefined ? <>
          <button type="button" disabled={busy} onClick={() => { setConfirm(false) }}>{t('cancel')}</button>
          <button type="button" disabled={busy || !validFeature} onClick={() => {
            run(async (signal) => {
              value(await transport.call('modeling.projects.rollbackSnapshot', {
                projectId, snapshotId: restoreId, scope: snapshotScope(feature.trim()), sessionId,
              }, signal))
              await reload(signal)
              if (!signal.aborted) {
                setConfirm(false)
                setMessage(t('restored'))
              }
            })
          }}>{t('confirmRollback')}</button>
        </> : <button type="button" disabled={busy || !validFeature || restoreId === undefined} onClick={() => { setConfirm(true) }}>{t('rollback')}</button>}
      </div>
    </> : null}
    <output aria-live="polite">{busy ? t('working') : message}</output>
  </div>
}
