/** Loads the exact editor bytes through the project guard and cancels superseded file reads. */
import { useEffect, useState } from 'react'
import type { DslDimension, ProjectId, WorkspaceWorkbenchSnapshot } from '@modeling/dsh-modeling-protocol'
import { DslDualViewEditor } from '../dsl/DslDualViewEditor.tsx'
import type { DslDocument, DslServices } from '../dsl/types.ts'
import { selectionText } from '../extensions/SelectionQuoteBridge.ts'
import type { SelectionQuoteBridge } from '../extensions/SelectionQuoteBridge.ts'
import { AlertTriangleIcon } from './WorkbenchIcons.tsx'

interface WorkbenchDslProps extends DslServices {
  readonly revision: WorkspaceWorkbenchSnapshot
  readonly projectId: ProjectId
  readonly sessionId: string
  readonly filePath: string
  readonly dimension: DslDimension
  readonly requirement: string
  readonly anchor: string
  readonly bridge: SelectionQuoteBridge | undefined
  readonly open: (uri: string) => void
  readonly align: (text: string) => void
}

/** @param props - keyed file and selection. @returns shared editable DSL surface. */
export function WorkbenchDsl(props: WorkbenchDslProps) {
  const { projectId, sessionId, filePath, dimension, requirement, anchor, bridge, open, transport, signal, t } = props
  const { revision } = props
  const [file, load] = useState<DslDocument>()
  const [error, fail] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    fail('')
    const combined = AbortSignal.any([controller.signal, signal])
    void transport.call('modeling.dsl.readFile', { projectId, relPath: filePath }, combined).then((result) => {
      if (combined.aborted) return
      if (result.ok) load({ ...result.value, projectId, filePath, dimension })
      else fail(result.error.message)
    }).catch((cause: unknown) => { if (!combined.aborted) fail(String(cause)) })
    return () => { controller.abort() }
  }, [projectId, filePath, dimension, transport, signal, revision])
  if (error) return <div className="modeling-wb-editor-state">
    <p className="modeling-wb-state-card" data-tone="alert" role="alert">
      <AlertTriangleIcon size={15} />
      <span>{error}</span>
    </p>
  </div>
  if (!file) return <div className="modeling-wb-editor-state">
    <p className="modeling-wb-state-card" role="status">
      <span className="modeling-wb-pulse" aria-hidden="true" />
      <span>{t('dslLoading')}</span>
    </p>
  </div>
  return <DslDualViewEditor {...{ transport, signal, t, sessionId, file }} highlightAnchor={anchor}
    highlightRequirementId={requirement} openResource={open}
    onQuote={item => bridge?.quote(selectionText(item)) ?? false}
    onAlign={(item) => { props.align(selectionText(item)) }} />
}
