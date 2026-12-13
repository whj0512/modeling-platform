/** Converts live text on demand and discards responses for superseded buffers. */
import { useEffect, useRef, useState } from 'react'
import { MODELING_ERROR_CODES } from '@modeling/dsh-modeling-protocol'
import type { ModelingRpcResult } from '@modeling/dsh-modeling-protocol'
import type { DslDocument, DslServices } from './types.ts'

type Projection = Extract<ModelingRpcResult<'modeling.dsl.toGraph'>, { ok: true }>['value']
interface Failure {
  readonly message: string
  readonly line?: number
  readonly missing?: boolean
}

/**
 * Checks ESD context at open and uses a single-entry cache for standalone diagrams.
 * @param file - project and feature scope.
 * @param services - authenticated transport.
 * @param text - current editable text.
 * @returns view selection, graph, warnings and diagnostics.
 */
export function useDslToGraph(file: DslDocument, services: DslServices, text: string) {
  const { dimension, filePath, projectId } = file
  const { transport, signal, t } = services
  const [graph, setGraph] = useState<Projection | null>(null)
  const [failure, setFailure] = useState<Failure | null>(null)
  const [busy, setBusy] = useState(false)
  const cache = useRef<{ readonly text: string; readonly result: Projection } | null>(null)
  const active = useRef<AbortController | null>(null)

  function project(show: boolean) {
    active.current?.abort()
    const controller = new AbortController()
    active.current = controller
    const control = AbortSignal.any([signal, controller.signal])
    setFailure(null)
    setBusy(true)
    void transport.call('modeling.dsl.toGraph', {
      dimension, dslText: text, ...(projectId ? { projectId, filePath } : {}),
    }, control).then((result) => {
      if (control.aborted) return
      setBusy(false)
      if (result.ok) {
        if (dimension !== 'ESD') cache.current = { text, result: result.value }
        if (show) setGraph(result.value)
      } else {
        const { code, details, message } = result.error
        const line = details.line
        if (code === MODELING_ERROR_CODES.ENVIRONMENT_DSL_REQUIRED) setFailure({ missing: true, message: t('dslMissing') })
        else if (typeof line === 'number' && Number.isInteger(line)) {
          setFailure({ line, message: String(line) + ':' + String(typeof details.column === 'number' ? details.column : 1) + ' ' + message })
        } else setFailure({ message })
      }
    }).catch((error: unknown) => {
      if (!control.aborted) {
        setBusy(false)
        setFailure({ message: error instanceof Error ? error.message : t('error') })
      }
    })
  }

  useEffect(() => {
    if (dimension === 'ESD') project(false)
    return () => { active.current?.abort() }
  }, [dimension, filePath, projectId])
  function edit() {
    active.current?.abort()
    setBusy(false)
    if (!failure?.missing) setFailure(null)
  }
  function show() {
    if (cache.current?.text === text) setGraph(cache.current.result)
    else project(true)
  }
  return { graph, failure, busy, show, edit, back: () => { setGraph(null) }, retry: () => { project(false) } }
}
