/** Portal targets keyed by Session and native tab, never by the last focused document. */
import { useCallback } from 'react'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'

/** The plugin instance owns only DOM attachment points, never selection or editor state. */
export class ToolbarTargets {
  private readonly elements = new Map<string, HTMLElement>()
  private readonly listeners = new Set<() => void>()

  /** @param listener - attachment observer. @returns unsubscribe callback. */
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /** @param id - session and tab. @returns the current portal container. */
  get(id: string) {
    return this.elements.get(id)
  }

  /** @param id - session and tab. @param element - owned portal target, cleared on unmount. */
  attach(id: string, element: HTMLElement | null) {
    if (element) this.elements.set(id, element)
    else this.elements.delete(id)
    for (const listener of this.listeners) listener()
  }
}

type DslToolbarActionsProps = PropsRuntime<'sidebar.right.tab.document.action'> & { readonly targets: ToolbarTargets }

/**
 * Reserves header controls for this tab's live editor.
 * @param props - session and tab scope.
 * @returns the portal target.
 */
export function DslToolbarActions({ useTabInfo, sessionId, targets }: DslToolbarActionsProps) {
  const { tab } = useTabInfo()
  const key = JSON.stringify([sessionId, tab.id])
  const attach = useCallback((element: HTMLElement | null) => { targets.attach(key, element) }, [key, targets])
  return <span className="modeling-dsl-actions" ref={attach} />
}
