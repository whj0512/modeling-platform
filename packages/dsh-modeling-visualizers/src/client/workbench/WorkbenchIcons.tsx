/** Decorative inline SVG icons for the modeling workbench and diff presentation layer. */
import type { ReactNode } from 'react'

/** Shared decorative icon sizing attributes. */
export interface WorkbenchIconProps {
  readonly size?: number
  readonly className?: string
}

function Svg({
  size = 14,
  className,
  children,
}: WorkbenchIconProps & { readonly children: ReactNode }): ReactNode {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
    >
      {children}
    </svg>
  )
}

/**
 * Renders a left-pointing arrow icon for returning to the active chat session.
 * @param props - icon size and optional class name.
 * @returns a decorative SVG icon.
 */
export function ArrowLeftIcon(props: WorkbenchIconProps): ReactNode {
  return (
    <Svg {...props}>
      <path d="M19 12H5" />
      <path d="m11 6-6 6 6 6" />
    </Svg>
  )
}

/**
 * Renders a magnifying glass icon for requirement search fields.
 * @param props - icon size and optional class name.
 * @returns a decorative SVG icon.
 */
export function SearchIcon(props: WorkbenchIconProps): ReactNode {
  return (
    <Svg {...props}>
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5" />
    </Svg>
  )
}

/**
 * Renders a folder icon for workspace feature groups.
 * @param props - icon size and optional class name.
 * @returns a decorative SVG icon.
 */
export function FolderIcon(props: WorkbenchIconProps): ReactNode {
  return (
    <Svg {...props}>
      <path d="M3 7a2 2 0 0 1 2-2h4.2l1.8 2H19a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z" />
    </Svg>
  )
}

/**
 * Renders a code-document icon for linked DSL paths and file lists.
 * @param props - icon size and optional class name.
 * @returns a decorative SVG icon.
 */
export function DocCodeIcon(props: WorkbenchIconProps): ReactNode {
  return (
    <Svg {...props}>
      <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-5Z" />
      <path d="M14 3v5h5" />
      <path d="M9 13h6" />
      <path d="M9 17h4" />
    </Svg>
  )
}

/**
 * Renders a source-jump icon for opening requirement Markdown lines.
 * @param props - icon size and optional class name.
 * @returns a decorative SVG icon.
 */
export function FileSourceIcon(props: WorkbenchIconProps): ReactNode {
  return (
    <Svg {...props}>
      <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7" />
      <path d="M15 3h6v6" />
      <path d="M10 14 21 3" />
    </Svg>
  )
}

/**
 * Renders a quote bubble icon for inserting requirement context into chat.
 * @param props - icon size and optional class name.
 * @returns a decorative SVG icon.
 */
export function QuoteIcon(props: WorkbenchIconProps): ReactNode {
  return (
    <Svg {...props}>
      <path d="M5 6h14a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-6l-4 3v-3H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2Z" />
      <path d="M8 10.5h8" />
      <path d="M8 13.5h5" />
    </Svg>
  )
}

/**
 * Renders a split-alignment icon for preparing DSL alignment actions.
 * @param props - icon size and optional class name.
 * @returns a decorative SVG icon.
 */
export function AlignIcon(props: WorkbenchIconProps): ReactNode {
  return (
    <Svg {...props}>
      <path d="M4 7h7" />
      <path d="M4 12h16" />
      <path d="M4 17h11" />
      <path d="m16 5 3 2-3 2" />
    </Svg>
  )
}

/**
 * Renders a connected-nodes icon for GraphDB relationship navigation.
 * @param props - icon size and optional class name.
 * @returns a decorative SVG icon.
 */
export function GraphLocateIcon(props: WorkbenchIconProps): ReactNode {
  return (
    <Svg {...props}>
      <circle cx="5.5" cy="12" r="2.5" />
      <circle cx="18.5" cy="6.5" r="2.5" />
      <circle cx="18.5" cy="17.5" r="2.5" />
      <path d="M7.8 11 16.2 7.5" />
      <path d="M7.8 13 16.2 16.5" />
    </Svg>
  )
}

/**
 * Renders a structured checklist icon for the requirements and DSL view tab.
 * @param props - icon size and optional class name.
 * @returns a decorative SVG icon.
 */
export function ChecklistIcon(props: WorkbenchIconProps): ReactNode {
  return (
    <Svg {...props}>
      <rect x="4" y="4" width="16" height="16" rx="2.5" />
      <path d="M8 9h8" />
      <path d="M8 13h8" />
      <path d="M8 17h5" />
    </Svg>
  )
}

/**
 * Renders a warning triangle icon for artifact warnings and error notices.
 * @param props - icon size and optional class name.
 * @returns a decorative SVG icon.
 */
export function AlertTriangleIcon(props: WorkbenchIconProps): ReactNode {
  return (
    <Svg {...props}>
      <path d="M10.3 4.3 2.7 17.5a2 2 0 0 0 1.7 3h15.2a2 2 0 0 0 1.7-3L13.7 4.3a2 2 0 0 0-3.4 0Z" />
      <path d="M12 9.5v4" />
      <path d="M12 17h.01" />
    </Svg>
  )
}

/**
 * Renders a close cross icon for overlay dismissal buttons.
 * @param props - icon size and optional class name.
 * @returns a decorative SVG icon.
 */
export function CloseIcon(props: WorkbenchIconProps): ReactNode {
  return (
    <Svg {...props}>
      <path d="m6 6 12 12" />
      <path d="m18 6-12 12" />
    </Svg>
  )
}

/**
 * Renders a right-pointing chevron rotated by CSS when details expand.
 * @param props - icon size and optional class name.
 * @returns a decorative SVG icon.
 */
export function ChevronIcon(props: WorkbenchIconProps): ReactNode {
  return (
    <Svg {...props}>
      <path d="m9 6 6 6-6 6" />
    </Svg>
  )
}

/**
 * Renders a side-by-side comparison icon for snapshot and DSL diff headers.
 * @param props - icon size and optional class name.
 * @returns a decorative SVG icon.
 */
export function DiffIcon(props: WorkbenchIconProps): ReactNode {
  return (
    <Svg {...props}>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M12 4v16" />
      <path d="M6.5 10h2.5" />
      <path d="M15 10h2.5" />
      <path d="M16.25 8.75v2.5" />
    </Svg>
  )
}

/**
 * Renders a blueprint cube emblem for empty workbench and editor states.
 * @param props - icon size and optional class name.
 * @returns a decorative SVG icon.
 */
export function EmptyWorkbenchIcon(props: WorkbenchIconProps): ReactNode {
  return (
    <Svg size={props.size ?? 32} {...(props.className !== undefined && { className: props.className })}>
      <path d="M12 3 4 7.5v9L12 21l8-4.5v-9L12 3Z" />
      <path d="m4 7.5 8 4.5 8-4.5" />
      <path d="M12 12v9" />
    </Svg>
  )
}
