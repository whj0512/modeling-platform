/** Decorative glyph for the Harness-owned sidebar button. */
import type { ReactNode } from 'react'

/** Sidebar requests the icon edge through the slot owner. */
export interface SmokeIconProps {
  readonly size: number
}

/**
 * Renders the glyph without duplicating the sidebar button's accessible label.
 * @param props - Harness icon sizing.
 * @returns a decorative icon.
 */
export function SmokeIcon({ size }: SmokeIconProps): ReactNode {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
      <path d="M3 12h4l3-6 4 12 3-6h4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}
