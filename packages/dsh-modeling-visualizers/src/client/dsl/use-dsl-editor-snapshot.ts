/** Content-addressed drafts and optimistic saves for a single mounted document. */
import { useEffect, useRef, useState } from 'react'
import { z } from 'zod'
import { MODELING_ERROR_CODES } from '@modeling/dsh-modeling-protocol'
import type { DslDocument, DslServices } from './types.ts'

const draftSchema = z.object({ recordSchemaVersion: z.literal(1), text: z.string(), sha256: z.string() })
function load(key: string, sha256: string) {
  try {
    const draft = draftSchema.safeParse(JSON.parse(localStorage.getItem(key) ?? 'null'))
    if (draft.success) return draft.data.sha256 === sha256 ? { text: draft.data.text } : { stale: true }
  } catch (_error) {
    return { unavailable: true }
  }
  return {}
}

/**
 * Commits only the submitted buffer and never drops edits made during a save.
 * @param file - original complete file and content precondition.
 * @param services - session services and cancellation.
 * @param sessionId - isolates parallel conversations.
 * @returns text, optimistic save and draft state.
 */
export function useDslEditorSnapshot(file: DslDocument, services: DslServices, sessionId: string) {
  const { projectId, filePath, sha256, readOnly } = file
  const { transport, t, signal } = services
  const key = JSON.stringify(['modeling-dsl', sessionId, projectId, filePath])
  const [draft] = useState(() => readOnly ? {} : load(key, sha256))
  const [saved, setSaved] = useState({ text: file.text.replace(/\r\n?/g, '\n'), sha256 })
  const [text, setText] = useState(draft.text ?? saved.text)
  const [failure, setFailure] = useState('')
  const [storageError, setStorageError] = useState(Boolean(draft.unavailable))
  const [saving, setSaving] = useState(false)
  const pending = useRef<AbortController | null>(null)
  const touched = useRef(false)
  const dirty = text !== saved.text
  useEffect(() => () => { pending.current?.abort() }, [])
  useEffect(() => {
    if (readOnly || (!dirty && !touched.current)) return
    touched.current = true
    try {
      if (dirty) localStorage.setItem(key, JSON.stringify({ recordSchemaVersion: 1, sha256: saved.sha256, text }))
      else localStorage.removeItem(key)
      setStorageError(false)
    } catch (_error) {
      setStorageError(true)
    }
  }, [key, text, dirty, readOnly, saved, sha256, draft])
  useEffect(() => {
    if (!dirty) return
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault() }
    window.addEventListener('beforeunload', warn)
    return () => { window.removeEventListener('beforeunload', warn) }
  }, [dirty])

  async function commit() {
    if (!projectId || !dirty || readOnly || pending.current || signal.aborted) return
    const controller = new AbortController()
    pending.current = controller
    const control = AbortSignal.any([controller.signal, signal])
    setSaving(true)
    setFailure('')
    const dslText = file.text.includes('\r\n') ? text.replaceAll('\n', '\r\n') : text
    try {
      const result = await transport.call('modeling.dsl.saveFile', {
        projectId, relPath: filePath, dslText, expectedSha256: saved.sha256,
      }, control)
      if (control.aborted) return
      if (result.ok) setSaved({ text, sha256: result.value.sha256 })
      else setFailure(result.error.code === MODELING_ERROR_CODES.CONFLICT ? t('dslConflict') : result.error.message)
    } finally {
      pending.current = null
      if (!control.aborted) setSaving(false)
    }
  }
  const save = () => { void commit().catch((error: unknown) => { setFailure(error instanceof Error ? error.message : t('error')) }) }
  return { text, edit: setText, save, saving, dirty, failure, storageError, draft, savedSha256: saved.sha256 }
}
