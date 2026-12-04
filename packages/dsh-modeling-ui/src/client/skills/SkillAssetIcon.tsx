/** Decorative Skill asset glyph for the Harness-owned sidebar button. */
import type { ReactNode } from 'react'

/** The size supplied by the sidebar. */
export interface SkillAssetIconProps {
  readonly size: number
}

/**
 * Renders the asset entry glyph.
 * @param props - icon sizing sent by Harness.
 * @returns a decorative icon.
 */
export function SkillAssetIcon({ size }: SkillAssetIconProps): ReactNode {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65">
      <path d="M3.5 6.5a2 2 0 0 1 2-2h4.2l1.8 2h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2v-11Z"
        strokeLinejoin="round" strokeLinecap="round" />
      <path d="M8 12.25h8M8 15.75h5" strokeLinecap="round" />
    </svg>
  )
}
