/** Decorative inline SVG icons for the Skill asset center presentation layer. */
import type { ReactNode } from 'react'

/** Shared icon sizing attributes. */
export interface SkillIconProps {
  readonly size?: number
  readonly className?: string
}

function Svg({
  size = 15,
  className,
  children,
}: SkillIconProps & { readonly children: ReactNode }): ReactNode {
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
 * Renders a magnifying glass icon for search inputs.
 * @param props - icon size and optional class name.
 * @returns a decorative SVG icon.
 */
export function SearchIcon(props: SkillIconProps): ReactNode {
  return (
    <Svg {...props}>
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5" />
    </Svg>
  )
}

/**
 * Renders an upload arrow icon for ZIP package import triggers.
 * @param props - icon size and optional class name.
 * @returns a decorative SVG icon.
 */
export function UploadIcon(props: SkillIconProps): ReactNode {
  return (
    <Svg {...props}>
      <path d="M12 15V4" />
      <path d="m7.5 8.5 4.5-4.5 4.5 4.5" />
      <path d="M4 16v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />
    </Svg>
  )
}

/**
 * Renders a right-pointing disclosure chevron rotated by CSS when expanded.
 * @param props - icon size and optional class name.
 * @returns a decorative SVG icon.
 */
export function ChevronIcon(props: SkillIconProps): ReactNode {
  return (
    <Svg {...props}>
      <path d="m9 6 6 6-6 6" />
    </Svg>
  )
}

/**
 * Renders a closed or open logical folder icon.
 * @param props - icon size, class name and expansion flag.
 * @returns a decorative SVG icon.
 */
export function FolderIcon({
  open = false,
  ...props
}: SkillIconProps & { readonly open?: boolean }): ReactNode {
  return (
    <Svg {...props}>
      {open ? (
        <>
          <path d="M3 7a2 2 0 0 1 2-2h4.2l1.8 2H19a2 2 0 0 1 2 2v1H3V7Z" />
          <path d="M3 10h18l-1.4 7.4A2 2 0 0 1 17.64 19H6.36a2 2 0 0 1-1.96-1.6L3 10Z" />
        </>
      ) : (
        <path d="M3 7a2 2 0 0 1 2-2h4.2l1.8 2H19a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z" />
      )}
    </Svg>
  )
}

/**
 * Renders a folder-plus icon for folder creation actions.
 * @param props - icon size and optional class name.
 * @returns a decorative SVG icon.
 */
export function FolderPlusIcon(props: SkillIconProps): ReactNode {
  return (
    <Svg {...props}>
      <path d="M3 7a2 2 0 0 1 2-2h4.2l1.8 2H19a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z" />
      <path d="M12 11v4" />
      <path d="M10 13h4" />
    </Svg>
  )
}

/**
 * Renders a document-code icon for package files.
 * @param props - icon size and optional class name.
 * @returns a decorative SVG icon.
 */
export function FileCodeIcon(props: SkillIconProps): ReactNode {
  return (
    <Svg {...props}>
      <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-5Z" />
      <path d="M14 3v5h5" />
      <path d="M9 13h6" />
      <path d="M9 16.5h4" />
    </Svg>
  )
}

/**
 * Renders a read-only lock emblem.
 * @param props - icon size and optional class name.
 * @returns a decorative SVG icon.
 */
export function LockIcon(props: SkillIconProps): ReactNode {
  return (
    <Svg {...props}>
      <rect x="5" y="11" width="14" height="9" rx="2" />
      <path d="M8 11V8a4 4 0 0 1 8 0v3" />
    </Svg>
  )
}

/**
 * Renders a specification document icon for the details view tab.
 * @param props - icon size and optional class name.
 * @returns a decorative SVG icon.
 */
export function DetailsIcon(props: SkillIconProps): ReactNode {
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
 * Renders a connected-nodes icon for the relationship graph tab.
 * @param props - icon size and optional class name.
 * @returns a decorative SVG icon.
 */
export function GraphIcon(props: SkillIconProps): ReactNode {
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
 * Renders an inbound artifact flow arrow for contract inputs.
 * @param props - icon size and optional class name.
 * @returns a decorative SVG icon.
 */
export function InputArrowIcon(props: SkillIconProps): ReactNode {
  return (
    <Svg {...props}>
      <path d="M4 12h11" />
      <path d="m11 7 5 5-5 5" />
      <path d="M19 5v14" />
    </Svg>
  )
}

/**
 * Renders an outbound artifact flow arrow for contract outputs.
 * @param props - icon size and optional class name.
 * @returns a decorative SVG icon.
 */
export function OutputArrowIcon(props: SkillIconProps): ReactNode {
  return (
    <Svg {...props}>
      <path d="M5 5v14" />
      <path d="M9 12h11" />
      <path d="m15 7 5 5-5 5" />
    </Svg>
  )
}

/**
 * Renders a parameters/sliders icon for contract parameters.
 * @param props - icon size and optional class name.
 * @returns a decorative SVG icon.
 */
export function SlidersIcon(props: SkillIconProps): ReactNode {
  return (
    <Svg {...props}>
      <path d="M4 7h10" />
      <path d="M18 7h2" />
      <circle cx="16" cy="7" r="2" />
      <path d="M4 17h4" />
      <path d="M12 17h8" />
      <circle cx="10" cy="17" r="2" />
    </Svg>
  )
}

/**
 * Renders a workflow branch icon for workflow reference lists and edges.
 * @param props - icon size and optional class name.
 * @returns a decorative SVG icon.
 */
export function WorkflowIcon(props: SkillIconProps): ReactNode {
  return (
    <Svg {...props}>
      <rect x="3" y="4" width="6" height="5" rx="1.2" />
      <rect x="15" y="4" width="6" height="5" rx="1.2" />
      <rect x="15" y="15" width="6" height="5" rx="1.2" />
      <path d="M9 6.5h6" />
      <path d="M12 6.5V17.5h3" />
    </Svg>
  )
}

/**
 * Renders a warning triangle icon for alert notices and overwrite confirmations.
 * @param props - icon size and optional class name.
 * @returns a decorative SVG icon.
 */
export function AlertIcon(props: SkillIconProps): ReactNode {
  return (
    <Svg {...props}>
      <path d="M10.3 4.3 2.7 17.5a2 2 0 0 0 1.7 3h15.2a2 2 0 0 0 1.7-3L13.7 4.3a2 2 0 0 0-3.4 0Z" />
      <path d="M12 9.5v4" />
      <path d="M12 17h.01" />
    </Svg>
  )
}

/**
 * Renders a close cross icon for modal dialog headers.
 * @param props - icon size and optional class name.
 * @returns a decorative SVG icon.
 */
export function CloseIcon(props: SkillIconProps): ReactNode {
  return (
    <Svg {...props}>
      <path d="m6 6 12 12" />
      <path d="m18 6-12 12" />
    </Svg>
  )
}

/**
 * Renders a blueprint cube emblem for empty selection states.
 * @param props - icon size and optional class name.
 * @returns a decorative SVG icon.
 */
export function EmptyCatalogIcon(props: SkillIconProps): ReactNode {
  return (
    <Svg size={props.size ?? 36} {...(props.className !== undefined && { className: props.className })}>
      <path d="M12 3 4 7.5v9L12 21l8-4.5v-9L12 3Z" />
      <path d="m4 7.5 8 4.5 8-4.5" />
      <path d="M12 12v9" />
    </Svg>
  )
}

/**
 * Renders a circular refresh arrow icon for reload triggers.
 * @param props - icon size and optional class name.
 * @returns a decorative SVG icon.
 */
export function RefreshIcon(props: SkillIconProps): ReactNode {
  return (
    <Svg {...props}>
      <path d="M20 11a8 8 0 1 0 2 5.3" />
      <path d="M20 4v7h-7" />
    </Svg>
  )
}

/**
 * Renders a plus icon for creation actions.
 * @param props - icon size and optional class name.
 * @returns a decorative SVG icon.
 */
export function PlusIcon(props: SkillIconProps): ReactNode {
  return (
    <Svg {...props}>
      <path d="M12 5v14" />
      <path d="M5 12h14" />
    </Svg>
  )
}

/**
 * Renders a back arrow icon for returning to parent views.
 * @param props - icon size and optional class name.
 * @returns a decorative SVG icon.
 */
export function ArrowLeftIcon(props: SkillIconProps): ReactNode {
  return (
    <Svg {...props}>
      <path d="M19 12H5" />
      <path d="m11 6-6 6 6 6" />
    </Svg>
  )
}

/**
 * Renders a grid layout icon for automatic graph positioning.
 * @param props - icon size and optional class name.
 * @returns a decorative SVG icon.
 */
export function LayoutGridIcon(props: SkillIconProps): ReactNode {
  return (
    <Svg {...props}>
      <rect x="4" y="4" width="6.5" height="6.5" rx="1.2" />
      <rect x="13.5" y="4" width="6.5" height="6.5" rx="1.2" />
      <rect x="4" y="13.5" width="6.5" height="6.5" rx="1.2" />
      <rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.2" />
    </Svg>
  )
}

/**
 * Renders a checkmark circle icon for validation and passing status notices.
 * @param props - icon size and optional class name.
 * @returns a decorative SVG icon.
 */
export function CheckCircleIcon(props: SkillIconProps): ReactNode {
  return (
    <Svg {...props}>
      <circle cx="12" cy="12" r="8.5" />
      <path d="m8.5 12.2 2.3 2.3 4.7-4.8" />
    </Svg>
  )
}
