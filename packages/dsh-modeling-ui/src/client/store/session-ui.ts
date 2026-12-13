/** Tracks template drafts and pending selection prefills for retained Session generations. */
import type { Context } from '@deepseek-ai/cordis'
import type { InputTriggerPick } from '@deepseek-ai/dsh-client-ui-input-trigger/client'
import type { PromptTemplateSpec, SessionPendingHitl, TemplateCompileDraft } from '@modeling/dsh-modeling-protocol'

type SessionId = InputTriggerPick['session']['sessionId']
type SlotValues = TemplateCompileDraft['slots']
type SessionScope = Pick<Context, 'effect'>

/** Holds the current durable decision per retained Root Session. */
export class SessionHitlStore {
  private readonly pending = new Map<SessionId, SessionPendingHitl>()

  /**
   * Reads the current decision for a Root Session.
   * @param sessionId - addressed Session.
   * @returns pending decision, if any.
   */
  get(sessionId: SessionId): SessionPendingHitl | undefined {
    return this.pending.get(sessionId)
  }

  /**
   * Applies a committed stream snapshot and reports whether the composer must change.
   * @param sessionId - addressed Session.
   * @param entry - current request, or undefined after settlement.
   * @returns whether the current gate changed.
   */
  set(sessionId: SessionId, entry: SessionPendingHitl | undefined): boolean {
    if (this.pending.get(sessionId)?.request.gateId === entry?.request.gateId) return false
    if (entry === undefined) this.pending.delete(sessionId)
    else this.pending.set(sessionId, entry)
    return true
  }
}

/** One transient form generation in a Session. */
export interface TemplateSlotDraft {
  readonly generation: number
  readonly template: PromptTemplateSpec
  readonly slots: SlotValues
}

interface SessionState {
  readonly scope: SessionScope
  readonly dispose: () => Promise<void>
  readonly prefills: Map<string, SlotValues>
  pendingSelection?: { readonly quote?: string; readonly template?: string }
  activeTemplateDraft: TemplateSlotDraft | undefined
}

/** Plugin-owned draft state scoped to the generation of each Session. */
export class SessionUiStore {
  private readonly sessions = new Map<SessionId, SessionState>()
  private readonly listeners = new Map<SessionId, Set<() => void>>()
  private generation = 0

  /**
   * Binds session cleanup to the native Session scope.
   * @param resolveScope - borrows the currently retained Session scope.
   */
  constructor(private readonly resolveScope: (sessionId: SessionId) => SessionScope | undefined) {}

  /**
   * Reads current state for one Session.
   * @param sessionId - Session identity.
   * @returns current immutable draft or undefined.
   */
  get(sessionId: SessionId): TemplateSlotDraft | undefined {
    return this.sessions.get(sessionId)?.activeTemplateDraft
  }

  /**
   * Subscribes to changes for one Session only.
   * @param sessionId - Session identity.
   * @param listener - external store notification.
   * @returns subscriber cleanup.
   */
  subscribe(sessionId: SessionId, listener: () => void): () => void {
    const listeners = this.listeners.get(sessionId) ?? new Set<() => void>()
    this.listeners.set(sessionId, listeners)
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
      if (listeners.size === 0) this.listeners.delete(sessionId)
    }
  }

  /**
   * Opens the selected template after the composer consumes the slash token.
   * @param sessionId - Session that owns the composer.
   * @param template - picked catalog definition.
   */
  openTemplateDraft(sessionId: SessionId, template: PromptTemplateSpec): void {
    const state = this.ensureSession(sessionId)
    if (state === undefined) return
    const prefill = state.prefills.get(template.templateId) ?? {}
    const slots = Object.fromEntries(template.userSlots.flatMap((slot) => {
      const value = Object.hasOwn(prefill, slot.key) ? prefill[slot.key] : undefined
      return slot.type !== 'auth-confirm' && value !== undefined ? [[slot.key, value]] : []
    }))
    state.activeTemplateDraft = { generation: ++this.generation, template, slots }
    state.prefills.delete(template.templateId)
    if (state.pendingSelection?.template === template.templateId) delete state.pendingSelection
    this.emit(sessionId)
  }

  /**
   * Updates one editable slot and reopens authorization when its scope changes.
   * @param sessionId - Session that owns the draft.
   * @param key - declared slot key.
   * @param value - new value.
   */
  setSlot(sessionId: SessionId, key: string, value: SlotValues[string]): void {
    const state = this.sessions.get(sessionId)
    const draft = state?.activeTemplateDraft
    if (state === undefined || draft === undefined) return
    const resetAuth = draft.template.requiresExplicitAuth !== undefined && key !== 'explicitAuth'
    state.activeTemplateDraft = { ...draft, slots: { ...draft.slots, [key]: value, ...(resetAuth ? { explicitAuth: false } : {}) } }
    this.emit(sessionId)
  }

  /**
   * Applies visual selection values to the active template or holds them for its next manual pick.
   * @param sessionId - Session receiving the selection.
   * @param templateId - draft eligible to receive it.
   * @param partialSlots - values to merge, with confirmation always owned by the user.
   */
  prefillTemplateSlot(sessionId: SessionId, templateId: string, partialSlots: SlotValues): void {
    const state = this.ensureSession(sessionId)
    if (state === undefined) return
    const { explicitAuth: _authorization, ...slots } = partialSlots
    const draft = state.activeTemplateDraft
    if (draft?.template.templateId === templateId) {
      const known = Object.fromEntries(Object.entries(slots).filter(([key]) => draft.template.userSlots.some(slot =>
        slot.key === key && slot.type !== 'auth-confirm')))
      state.activeTemplateDraft = { ...draft, slots: {
        ...draft.slots, ...known, ...(draft.template.requiresExplicitAuth === undefined ? {} : { explicitAuth: false }),
      } }
      this.emit(sessionId)
    } else {
      state.prefills.set(templateId, { ...state.prefills.get(templateId), ...slots })
    }
  }

  /**
   * Queues delivery until the selected Session's composer has mounted.
   * @param sessionId - owner of the selection.
   * @param selection - literal quote or manually triggered template hint.
   */
  stage(sessionId: SessionId, selection: NonNullable<SessionState['pendingSelection']>): void {
    const state = this.ensureSession(sessionId)
    if (!state) return
    state.pendingSelection = selection
    this.emit(sessionId)
  }

  /** @param sessionId - receiving Session. @returns pending handoff for the dock. */
  pending(sessionId: SessionId) {
    return this.sessions.get(sessionId)?.pendingSelection
  }

  /** @param sessionId - Session whose handoff has been consumed or dismissed. */
  dismiss(sessionId: SessionId): void {
    const state = this.sessions.get(sessionId)
    if (state) delete state.pendingSelection
    this.emit(sessionId)
  }

  /**
   * Dismisses the selected template and its local form.
   * @param sessionId - Session owning the selection.
   */
  closeDraft(sessionId: SessionId): void {
    const state = this.sessions.get(sessionId)
    if (state === undefined) return
    state.activeTemplateDraft = undefined
    this.emit(sessionId)
  }

  /**
   * Tears down owned drafts and Session effects when the plugin unloads.
   */
  async dispose(): Promise<void> {
    await Promise.all([...this.sessions.values()].map(state => state.dispose()))
    this.listeners.clear()
  }

  private ensureSession(sessionId: SessionId): SessionState | undefined {
    const scope = this.resolveScope(sessionId)
    if (scope === undefined) return undefined
    const existing = this.sessions.get(sessionId)
    if (existing?.scope === scope) return existing
    const dispose = scope.effect(() => () => {
      if (this.sessions.get(sessionId)?.scope === scope) {
        this.sessions.delete(sessionId)
        this.emit(sessionId)
      }
    }, 'modeling-templates: session draft generation')
    const session = { scope, dispose, prefills: new Map<string, SlotValues>(), activeTemplateDraft: undefined }
    this.sessions.set(sessionId, session)
    return session
  }

  private emit(sessionId: SessionId): void {
    for (const listener of this.listeners.get(sessionId) ?? []) listener()
  }
}
