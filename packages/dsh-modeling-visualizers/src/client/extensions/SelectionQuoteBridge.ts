/** Explicit user actions transfer selections to one Session. Slash dispatch stays manual. */
import type { Context } from '@deepseek-ai/cordis'
import type { SessionStandardProps } from '@deepseek-ai/dsh-client-ui-slots'
// Shares the UI plugin's Session-owned draft service.
import type {} from '@modeling/dsh-modeling-ui/client'
import type { TemplateCompileDraft } from '@modeling/dsh-modeling-protocol'
import type { SelectionContext } from '../dsl/types.ts'
import type { Element } from '../graph-g6/types.ts'

type SessionId = SessionStandardProps['sessionId']

/** @param item - graph or editor selection. @returns self-contained text for the composer. */
export function selectionText(item: Element | SelectionContext): string {
  if ('filePath' in item) return [item.filePath, item.dimension, item.elementType, item.elementName].join(' · ') + '\n' + item.summary
  if (item.type === 'line') return item.source + ' → ' + item.data.predicate + ' → ' + item.target + '\n' + item.data.origin + ' · ' + item.data.predicateIri
  return [item.data.identifier, item.data.name ?? item.data.label, item.data.iri, item.data.description].filter(Boolean).join('\n')
}

/** Routes quotes and prefill requests through the selected Session's own input dock. */
export class SelectionQuoteBridge {
  /** @param ctx - plugin service owner. @param sessionId - addressed workspace Session. */
  constructor(private readonly ctx: Pick<Context, 'uiWorkspace' | 'modelingSessionUi'>, private readonly sessionId: SessionId) {}

  /** @param text - literal selection. @returns whether a non-empty selection was staged. */
  quote(text: string): boolean {
    if (!text.trim()) return false
    this.ctx.uiWorkspace.openSession(this.sessionId)
    this.ctx.modelingSessionUi.store.stage(this.sessionId, { quote: text })
    return true
  }

  /** @param template - manual slash command. @param slots - user-editable values only. */
  prefill(template: string, slots: TemplateCompileDraft['slots']): void {
    this.ctx.uiWorkspace.openSession(this.sessionId)
    const { store } = this.ctx.modelingSessionUi
    store.prefillTemplateSlot(this.sessionId, template, slots)
    store.stage(this.sessionId, { template })
  }
}
