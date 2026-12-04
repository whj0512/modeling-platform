/** A native modal for explicit catalog actions. */
import { useEffect, useId, useRef } from 'react'
import type { ReactNode } from 'react'

import { CloseIcon } from './SkillIcons.tsx'

/** Dialog message, body and escape-key action. */
export interface SkillDialogProps {
  readonly title: string
  readonly children: ReactNode
  readonly onCancel: () => void
  readonly closeLabel?: string
}

/**
 * Shows a modal and restores focus when it closes.
 * @param props - localized dialog label and body.
 * @returns a native dialog with focus containment.
 */
export function SkillDialog({ title, children, onCancel, closeLabel }: SkillDialogProps): ReactNode {
  const ref = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  useEffect(() => {
    const dialog = ref.current
    dialog?.showModal()
    return () => { dialog?.close() }
  }, [])
  return (
    <dialog ref={ref} className="modeling-skill-dialog" aria-labelledby={titleId} onCancel={(event) => {
      event.preventDefault()
      onCancel()
    }}>
      <div className="modeling-dialog-header">
        <h2 id={titleId}>{title}</h2>
        {closeLabel !== undefined && (
          <button type="button" className="modeling-dialog-close" aria-label={closeLabel} onClick={onCancel}>
            <CloseIcon size={16} />
          </button>
        )}
      </div>
      <div className="modeling-dialog-body">{children}</div>
    </dialog>
  )
}
