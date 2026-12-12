/** Navigates the immutable child graphs opened from the draft canvas. */
import { ChevronIcon, LockIcon } from '../skills/SkillIcons.tsx'
import type { Locale } from '../workflow-copy.ts'

interface SubWorkflowBreadcrumbProps {
  readonly labels: readonly string[]
  readonly t: Locale
  readonly onJump: (index: number) => void
}

/** @param props - opened graph labels and ancestor selection. @returns accessible workflow navigation. */
export function SubWorkflowBreadcrumb({ labels, t, onJump }: SubWorkflowBreadcrumbProps) {
  return <nav className="modeling-studio-breadcrumb" aria-label={t('studioReadonly')}>
    {labels.map((label, index) => <span key={index} className="modeling-studio-crumb">
      {index > 0 && <ChevronIcon size={12} className="modeling-studio-crumb-sep" />}
      <button type="button" aria-current={index === labels.length - 1 ? 'page' : undefined}
        onClick={() => { onJump(index) }}>{label}</button>
    </span>)}
    {labels.length > 1 && <span className="modeling-badge"><LockIcon size={11} /><span>{t('studioReadonly')}</span></span>}
  </nav>
}
