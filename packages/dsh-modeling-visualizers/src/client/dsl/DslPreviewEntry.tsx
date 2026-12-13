/** Resolves complete native file bytes to a guarded project editor or read-only view. */
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import type { DocumentPreviewProps } from '@deepseek-ai/dsh-client-ui-sidebar-documentpreview/client'
// Adds the standard composer actions to session-scoped slots.
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import { parseFileAddress, fileAddressFor } from '@deepseek-ai/dsh-util-workspace-path'
import { relativePathSchema } from '@modeling/dsh-modeling-protocol'
import type { ModelingProjectRecord } from '@modeling/dsh-modeling-protocol'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'
import { DslDualViewEditor } from './DslDualViewEditor.tsx'
import { detectDimension } from './dsl-dimension-detect.ts'
import type { ToolbarTargets } from './DslToolbarActions.tsx'
import type { DslServices } from './types.ts'

type DslPreviewEntryProps = DocumentPreviewProps & PropsLocale<'modelingFiles'> & {
  readonly targets: ToolbarTargets
  readonly transport: DslServices['transport']
  readonly pluginSignal: AbortSignal
}

// The target Harness exposes this action ahead of its published declarations.
function supportsQuote(actions: object): actions is { insertQuote: (text: string) => boolean } {
  return 'insertQuote' in actions && typeof actions.insertQuote === 'function'
}

function decode(data: Uint8Array) {
  try {
    return { text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data), sha256: bytesToHex(sha256(data)) }
  } catch (_error) {
    return null
  }
}

/**
 * Binds actions and reads to the owning Session and tab.
 * @param props - Harness preview owner and injected services.
 * @returns the scoped editor or an explicit loading/decoding failure.
 */
export function DslPreviewEntry(props: DslPreviewEntryProps) {
  const { resourceAddress, sessionId, useSessions, useTabInfo, content, inputActions, transport, targets, pluginSignal, t } = props
  const { tab } = useTabInfo()
  const workspaceRoot = useSessions(list => list.byId[sessionId]?.cwd)
  const toolbar = useSyncExternalStore(targets.subscribe, () => targets.get(JSON.stringify([sessionId, tab.id])))
  const signal = useMemo(() => AbortSignal.any([pluginSignal, tab.signal]), [pluginSignal, tab.signal])
  const bytes = content.kind === 'bytes' ? content.data : null
  const source = useMemo(() => bytes ? decode(bytes) : content.kind === 'text' && content.eof
    ? decode(new TextEncoder().encode(content.text)) : null, [bytes, content])
  const address = parseFileAddress(resourceAddress)
  const path = address?.path ?? ''
  const relative = parseFileAddress(fileAddressFor(sessionId, workspaceRoot, path))?.path ?? ''
  const local = address?.scope === 'session' && address.sessionId === sessionId && relativePathSchema.safeParse(relative).success
  const root = local ? workspaceRoot : undefined
  const [resolved, setResolved] = useState<{
    root: string
    path: string
    project?: ModelingProjectRecord
    disk?: { text: string; sha256: string; readOnly: boolean }
    error?: string
  }>()
  useEffect(() => {
    if (!root) return
    const controller = new AbortController()
    const control = AbortSignal.any([controller.signal, signal])
    void transport.call('modeling.projects.resolveByWorkspace', { workspaceRoot: root }, control).then(async (result) => {
      if (!result.ok) throw new Error(result.error.message)
      const disk = await transport.call('modeling.dsl.readFile', { projectId: result.value.projectId, relPath: relative }, control)
      if (!disk.ok) throw new Error(disk.error.message)
      if (!control.aborted) setResolved({ root, path, project: result.value, disk: disk.value })
    }).catch((error: unknown) => {
      if (!control.aborted) setResolved({ root, path, error: error instanceof Error ? error.message : t('error') })
    })
    return () => { controller.abort() }
  }, [root, signal, transport, t, relative, path, source?.sha256])
  if (root && (root !== resolved?.root || path !== resolved.path)) return <p role="status">{t('dslLoading')}</p>
  const document = root && resolved?.disk ? resolved.disk : source
  if (!document) return <p role="alert">{t('dslSourceError')}</p>
  const dimension = detectDimension(path, document.text)
  if (!dimension) return <p role="alert">{t('dslUnknown')}</p>

  const project = root ? resolved?.project : undefined
  const locked = relative.toLowerCase().split('/').includes('.modeling') || project?.readonlyBaselinePaths.some(entry =>
    ('/' + relative + '/').toLowerCase().startsWith(('/' + entry + '/').toLowerCase()))
  return <>
    {root && resolved?.error && <p role="alert">{resolved.error}</p>}
    <DslDualViewEditor transport={transport} t={t} sessionId={sessionId} toolbar={toolbar ?? null} signal={signal}
      file={{ ...document, dimension, filePath: local ? relative : path,
        readOnly: !project || Boolean(locked) || Boolean(resolved?.disk?.readOnly),
        ...(project ? { projectId: project.projectId } : {}) }}
      openResource={(uri) => { tab.actions.openResource(uri, { preferNewPane: true }) }}
      onQuote={item => supportsQuote(inputActions)
        && inputActions.insertQuote([item.filePath, item.dimension, item.elementType, item.elementName]
          .join(' · ') + '\n' + item.summary)} />
  </>
}
