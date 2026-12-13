/** Mounts optional extension views only for the lifetime of their registration. */
import { useMemo, useSyncExternalStore } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type { DocumentPreviewProps } from '@deepseek-ai/dsh-client-ui-sidebar-documentpreview/client'
import { parseFileAddress } from '@deepseek-ai/dsh-util-workspace-path'
import { ModelingVisualizerRegistry } from '../registry.ts'

type ExtensionPreviewProps = DocumentPreviewProps & { readonly registry: ModelingVisualizerRegistry }

function ExtensionPreview({ content, registry, resourceAddress }: ExtensionPreviewProps) {
  const path = parseFileAddress(resourceAddress)?.path ?? resourceAddress
  const text = content.kind === 'text' ? content.text : ''
  const parsed = useMemo((): unknown => {
    if (content.kind !== 'text' || !content.eof || !path.toLowerCase().endsWith('.json')) return undefined
    try {
      return JSON.parse(text)
    } catch (_error) {
      // Unrecognized input retains its text fallback.
      return undefined
    }
  }, [content, path, text])
  const spec = useSyncExternalStore(registry.subscribe, () => registry.resolve(path, parsed))
  return spec && content.kind === 'text' && content.eof
    ? <spec.component filePath={path} text={text} parsedContent={parsed} /> : <pre>{text}</pre>
}

/** @param ctx - plugin lifetime owning the client-only service. */
export function registerVisualizers(ctx: Context): void {
  const registry: ModelingVisualizerRegistry = new ModelingVisualizerRegistry((spec) => {
    const id = spec.id
    const removeSlot = ctx.effect(() => ctx.slots.inject('sidebar.right.tab.document', () => ctx.slots.register({
      name: 'sidebar.right.tab.document', key: id, inject: () => ({ registry }),
    }, ExtensionPreview)), 'modeling-visualizers: contributed document slot')
    const removePreview = ctx.effect(() => ctx.documentPreviews.register({
      id, title: spec.title, extensions: spec.extensions, priority: 'extension', loading: 'text-pages',
    }), 'modeling-visualizers: contributed document metadata')
    return () => { void Promise.all([removePreview(), removeSlot()]).catch((error: unknown) => { ctx.logger.error(error) }) }
  })
  ctx.effect(() => ctx.provide('modelingVisualizers', registry), 'modeling-visualizers: renderer registry')
}
