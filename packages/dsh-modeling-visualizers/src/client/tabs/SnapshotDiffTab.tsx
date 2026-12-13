/** Live comparison of DSL documents and changed document entries. */
import { useEffect, useState } from 'react'
import { parsePatch } from 'diff'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { sessionFileAddress } from '@deepseek-ai/dsh-util-workspace-path'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { Context } from '@deepseek-ai/cordis'
import { SelectionQuoteBridge } from '../extensions/SelectionQuoteBridge.ts'
import { AlertTriangleIcon, DiffIcon, DocCodeIcon, FileSourceIcon } from '../workbench/WorkbenchIcons.tsx'

type SnapshotDiffTabProps = PropsRuntime<'sidebar.right.pane.tab'> & PropsLocale<'modelingFiles'> & {
  readonly services: Pick<Context, 'uiWorkspace' | 'modelingSessionUi'>
}

function columns(patch: string) {
  const rows: { left?: string; right?: string; marker?: boolean }[] = []
  for (const file of parsePatch(patch)) {
    for (const hunk of file.hunks) {
      rows.push({ left: '−' + String(hunk.oldStart), right: '+' + String(hunk.newStart), marker: true })
      let cursor = rows.length
      for (const line of hunk.lines) {
        const text = line.slice(1)
        if (line.startsWith('-')) rows.push({ left: text })
        else if (line.startsWith('+')) {
          const row = rows[cursor++]
          if (row) row.right = text
          else rows.push({ right: text })
        } else if (line.startsWith(' ')) {
          rows.push({ left: text, right: text })
          cursor = rows.length
        }
      }
    }
  }
  return rows.map((row) => {
    const { left, right } = row
    if (left === undefined || right === undefined || left === right) return row
    if (left.replace(/\r$/, '') !== right.replace(/\r$/, '')) return row
    return { ...row, left: visibleEnding(left), right: visibleEnding(right) }
  })
}

function visibleEnding(text: string) {
  return text.endsWith('\r') ? text.slice(0, -1) + ' ⟨CRLF⟩' : text + ' ⟨LF⟩'
}

/**
 * Reopens the same comparison from its persisted URI after refresh.
 * @param props - resource hook and receiving Session.
 * @returns aligned changes or selectable itemizer entries.
 */
export function SnapshotDiffTab({ useTabInfo, useResource, sessionId, t, services }: SnapshotDiffTabProps) {
  const { tab } = useTabInfo()
  const { value: data, status, failure } = useResource<'modeling'>(tab.contentId)
  const [chosen, choose] = useState<readonly string[]>([])
  useEffect(() => { choose([]) }, [tab.contentId])
  if (status === 'failed') return <section className="modeling-dsl-diff">
    <p className="modeling-wb-alert" role="alert">
      <AlertTriangleIcon size={14} />
      <span>{failure?.message}</span>
    </p>
  </section>
  if (!data || !('comparison' in data)) return <section className="modeling-dsl-diff">
    <p className="modeling-wb-notice" role="status">
      <span className="modeling-wb-pulse" aria-hidden="true" />
      <span>{t('loading')}</span>
    </p>
  </section>
  const paths = data.chunks.flatMap(item => item.after && chosen.includes(item.after) ? [item.after] : [])
  if (data.mode === 'chunks') return <section className="modeling-dsl-diff">
    <header className="modeling-diff-head">
      <span className="modeling-diff-title"><DiffIcon size={15} /><h3>{t('chunkDiff')}</h3></span>
      <code className="modeling-diff-range">{data.left} → {data.right}</code>
    </header>
    {!data.chunks.length && <p className="modeling-diff-empty">{t('noChanges')}</p>}
    <div className="modeling-diff-chunks">
      {data.chunks.map(({ kind, before, after }) => <label key={JSON.stringify([before, after])} data-change={kind}>
        <input type="checkbox" disabled={!after} checked={Boolean(after && paths.includes(after))} onChange={(event) => {
          if (after) choose(event.target.checked ? [...chosen, after] : chosen.filter(value => value !== after))
        }} /> {t(kind)} · {before}{after && before && before !== after ? ' → ' : ''}{after !== before && after}
      </label>)}
    </div>
    <div className="modeling-diff-actions">
      <Button size="sm" variant="primary" disabled={!paths.length} onClick={() => {
        new SelectionQuoteBridge(services, sessionId).prefill('model-feature', { featureMdPaths: paths })
      }}>{t('chunkModel')}</Button>
    </div>
  </section>
  return <section className="modeling-dsl-diff">
    <header className="modeling-diff-head">
      <span className="modeling-diff-title"><DiffIcon size={15} /><h3>{t('dslDiff')}</h3></span>
      <code className="modeling-diff-range">{data.left} → {data.right}</code>
    </header>
    {!data.documents.length && <p className="modeling-diff-empty">{t('noChanges')}</p>}
    {data.documents.map(({ relPath, unified, alignmentChangesPath }) => <article className="modeling-diff-doc" key={relPath}>
      <div className="modeling-diff-doc-head">
        <h4><DocCodeIcon size={13} /><span>{relPath}</span></h4>
        {alignmentChangesPath && <Button size="sm" variant="outline" onClick={() => {
          tab.actions.openResource(sessionFileAddress(sessionId, alignmentChangesPath))
        }}>
          <FileSourceIcon size={12} />
          <span>{t('dslAlign')}</span>
        </Button>}
      </div>
      <div className="modeling-diff-table-wrap">
        <table>
          <thead><tr><th>{t('dslHistory')}</th><th>{t('dslCurrent')}</th></tr></thead>
          <tbody>{columns(unified).map(({ left, right, marker }, index) => <tr key={index}
            className={marker ? 'modeling-dsl-hunk' : left !== right ? 'modeling-dsl-change' : ''}>
            <td>{left}</td><td>{right}</td>
          </tr>)}</tbody>
        </table>
      </div>
    </article>)}
  </section>
}
