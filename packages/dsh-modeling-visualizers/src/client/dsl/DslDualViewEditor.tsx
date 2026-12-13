/** Shared document and workbench editor with one-way visual projection. */
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { buildModelingResourceUri } from '@modeling/dsh-modeling-protocol'
import type { DslDocument, DslServices, SelectionContext } from './types.ts'
import type { ElementSummary } from './flow/strategies/types.ts'
import { FlowReadOnlyCanvas } from './flow/FlowReadOnlyCanvas.tsx'
import { CodeMirrorDslEditor } from './editor/CodeMirrorDslEditor.tsx'
import { useDslEditorSnapshot } from './use-dsl-editor-snapshot.ts'
import { useDslToGraph } from './use-dsl-to-graph.ts'

/** Embeddable surface. Omitting a toolbar target keeps all actions in the editor. */
export interface DslDualViewEditorProps extends DslServices {
  readonly sessionId: string
  readonly file: DslDocument
  readonly highlightAnchor?: string
  readonly highlightRequirementId?: string
  readonly toolbar?: HTMLElement | null
  readonly openResource: (address: string) => void
  readonly onAlign?: (selection: SelectionContext) => void
  readonly onQuote: (selection: SelectionContext) => boolean
}

/**
 * Starts a distinct editor lifetime for every Session, file or disk revision.
 * @param props - embedded or native document inputs.
 * @returns the editing surface.
 */
export function DslDualViewEditor(props: DslDualViewEditorProps) {
  const { sessionId, file } = props
  return <Surface key={JSON.stringify([sessionId, file.projectId, file.filePath, file.sha256, file.readOnly])} {...props} />
}

function Surface(props: DslDualViewEditorProps) {
  const { file, t, toolbar, sessionId, transport, openResource, onQuote, signal } = props
  const { filePath, projectId, dimension, readOnly } = file
  const snapshot = useDslEditorSnapshot(file, props, sessionId)
  const visual = useDslToGraph(file, props, snapshot.text)
  const [element, select] = useState<ElementSummary | null>(null)
  const [selection, setSelection] = useState('')
  const [expanded, expand] = useState(false)
  const [notice, notify] = useState('')
  const comparison = useRef<AbortController | null>(null)
  const viewing = visual.graph !== null
  const active = viewing ? element : selection ? { elementName: filePath, elementType: 'dsl', summary: selection } : null
  useEffect(() => () => { comparison.current?.abort() }, [])
  useEffect(() => {
    if (!expanded) return
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') expand(false) }
    window.addEventListener('keydown', escape)
    return () => { window.removeEventListener('keydown', escape) }
  }, [expanded])
  function quote() {
    if (active) notify(t(onQuote({ ...active, filePath, dimension }) ? 'dslQuoted' : 'dslQuoteError'))
  }
  async function compare() {
    if (!projectId) return
    notify('')
    comparison.current?.abort()
    comparison.current = new AbortController()
    const control = AbortSignal.any([signal, comparison.current.signal])
    const result = await transport.call('modeling.projects.listSnapshots', { projectId }, control)
    if (control.aborted) return
    if (!result.ok) {
      notify(result.error.message)
      return
    }
    const candidates = result.value.filter(item => Object.hasOwn(item.files, filePath))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    const older = candidates.find(item => item.files[filePath]?.sha256 !== snapshot.savedSha256) ?? candidates[0]
    if (!older) {
      notify(t('dslHistoryMissing'))
      return
    }
    openResource(buildModelingResourceUri({ kind: 'diff', left: older.snapshotId, right: filePath, relPath: filePath, mode: 'text', projectId }))
  }
  const actions = <div className="modeling-dsl-actions">
    {!readOnly && !viewing && <Button size="sm" variant={snapshot.dirty ? 'primary' : 'ghost'}
      disabled={snapshot.saving || !snapshot.dirty} onClick={snapshot.save} title={t('dslSave') + ' (Ctrl+S)'}>
      {snapshot.dirty ? '● ' : ''}{t('dslSave')}
    </Button>}
    <Button size="sm" disabled={!projectId} onClick={() => {
      void compare().catch((error: unknown) => { notify(error instanceof Error ? error.message : t('error')) })
    }}>{t('dslDiff')}</Button>
    {props.onAlign && active && <Button size="sm" onClick={() => { props.onAlign?.({ ...active, filePath, dimension }) }}>{t('wbAlign')}</Button>}
    <Button size="sm" disabled={!active} onClick={quote}>{t('dslQuote')}</Button>
  </div>
  const { failure, graph } = visual
  const surface = <section className={'modeling-dsl' + (expanded ? ' modeling-dsl-expanded' : '')} aria-label={filePath}>
    <header>
      <Button size="sm" aria-pressed={!viewing} onClick={() => { visual.back(); select(null); notify('') }}>{t('dslText')}</Button>
      <Button size="sm" aria-pressed={viewing} disabled={visual.busy || failure?.missing}
        title={failure?.missing ? failure.message : t('dslVisual')} onClick={() => { if (!viewing) { notify(''); visual.show() } }}>
        {t('dslVisual')}
      </Button>
      <Button size="sm" className="modeling-dsl-expand" onClick={() => { expand(!expanded) }}>
        {t(expanded ? 'dslCollapse' : 'dslExpand')}
      </Button>
      {toolbar && !expanded ? createPortal(actions, toolbar) : actions}
    </header>
    {(snapshot.failure || failure) && <div role="alert">{snapshot.failure || failure?.message}
      {failure?.missing && <Button size="sm" onClick={visual.retry}>{t('dslRetry')}</Button>}
    </div>}
    {snapshot.storageError && <div role="alert">{t('dslStorage')}</div>}
    {graph?.warnings.map((message, index) => <div role="status" key={index}>{message}</div>)}
    <CodeMirrorDslEditor dimension={dimension} text={snapshot.text} visible={!viewing} readOnly={readOnly}
      save={snapshot.save} edit={(value) => { snapshot.edit(value); visual.edit(); notify('') }} select={setSelection}
      anchor={props.highlightAnchor ?? ''} requirement={props.highlightRequirementId ?? ''}
      diagnostic={failure?.line ? { line: failure.line, message: failure.message } : null} />
    {graph && <FlowReadOnlyCanvas model={graph.graphJson} select={select} selected={element} quote={quote} t={t} />}
    <footer aria-live="polite">
      <span>{dimension}</span>
      <span>{readOnly ? t('dslReadOnly') : snapshot.dirty ? t('dslUnsaved') : t('dslSaved')}</span>
      {snapshot.dirty && snapshot.draft.text !== undefined && t('dslDraft')}
      {snapshot.draft.stale && !snapshot.dirty && snapshot.savedSha256 === file.sha256 && t('dslStale')}
      {visual.busy ? t('dslLoading') : notice}
    </footer>
  </section>
  return expanded ? createPortal(surface, document.body) : surface
}
