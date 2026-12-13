/** Text-only modeling Diff tab backed by the Host comparison service. */
import { useEffect, useState } from 'react'
import { parsePatch } from 'diff'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { sessionFileAddress } from '@deepseek-ai/dsh-util-workspace-path'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { parseModelingResourceUri } from '@modeling/dsh-modeling-protocol'
import type { ModelingRpcResult } from '@modeling/dsh-modeling-protocol'
import type { DslServices } from './types.ts'

type DslDiffTabProps = PropsRuntime<'sidebar.right.pane.tab'> & PropsLocale<'modelingFiles'> & {
  readonly transport: DslServices['transport']
}
type Comparison = Extract<ModelingRpcResult<'modeling.artifacts.getDiffSnapshot'>, { ok: true }>['value']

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
  return rows
}

/**
 * Opens a disk-versus-snapshot comparison without a second modeling resource provider.
 * @param props - native resource tab and Host transport.
 * @returns aligned text hunks and links to the alignment log.
 */
export function DslDiffTab({ useTabInfo, sessionId, t, transport }: DslDiffTabProps) {
  const { tab } = useTabInfo()
  const [data, setData] = useState<Comparison>()
  const [error, fail] = useState('')
  const { contentId, signal } = tab
  useEffect(() => {
    const selection = parseModelingResourceUri(contentId)
    if (selection?.kind !== 'diff') return
    const { kind: _kind, ...request } = selection
    const control = new AbortController()
    const combined = AbortSignal.any([control.signal, signal])
    setData(undefined)
    fail('')
    void transport.call('modeling.artifacts.getDiffSnapshot', request, combined).then((result) => {
      if (!combined.aborted) {
        if (result.ok) setData(result.value)
        else fail(result.error.message)
      }
    }).catch((cause: unknown) => {
      if (!combined.aborted) fail(cause instanceof Error ? cause.message : t('error'))
    })
    return () => { control.abort() }
  }, [contentId, tab.navigation.revision, transport, signal, t])
  if (error) return <p role="alert">{error}</p>
  if (!data) return <p>{t('loading')}</p>
  return <section className="modeling-dsl-diff">
    <h3>{t('dslDiff')}</h3>
    <p>{data.left} → {data.right}</p>
    {!data.documents.length && <p>{t('noChanges')}</p>}
    {data.documents.map(({ relPath, unified, alignmentChangesPath }) => <article key={relPath}>
      {alignmentChangesPath && <Button size="sm" onClick={() => {
        tab.actions.openResource(sessionFileAddress(sessionId, alignmentChangesPath))
      }}>{t('dslAlign')}</Button>}
      <table>
        <thead><tr><th>{t('dslHistory')}</th><th>{t('dslCurrent')}</th></tr></thead>
        <tbody>{columns(unified).map(({ left, right, marker }, index) => <tr key={index}
          className={marker ? 'modeling-dsl-hunk' : left !== right ? 'modeling-dsl-change' : ''}>
          <td>{left}</td><td>{right}</td>
        </tr>)}</tbody>
      </table>
    </article>)}
  </section>
}
