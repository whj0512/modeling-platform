/** Decorative inline SVG icons for the GraphDB relationship graph presentation layer. */
import type { ReactNode } from 'react'

/** Shared decorative icon sizing attributes. */
export interface GraphIconProps {
  readonly size?: number
  readonly className?: string
}

function Svg({
  size = 14,
  className,
  children,
}: GraphIconProps & { readonly children: ReactNode }): ReactNode {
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
 * Renders a stacked repository cylinder icon for GraphDB source badges.
 * @param props - icon size and optional class name.
 * @returns a decorative SVG icon.
 */
export function GraphDatabaseIcon(props: GraphIconProps): ReactNode {
  return (
    <Svg {...props}>
      <ellipse cx="12" cy="6" rx="7.5" ry="3" />
      <path d="M4.5 6v6c0 1.66 3.36 3 7.5 3s7.5-1.34 7.5-3V6" />
      <path d="M4.5 12v6c0 1.66 3.36 3 7.5 3s7.5-1.34 7.5-3v-6" />
    </Svg>
  )
}

/**
 * Renders a connected ontology-graph emblem for empty and onboarding states.
 * @param props - icon size and optional class name.
 * @returns a decorative SVG icon.
 */
export function GraphEmptyIcon(props: GraphIconProps): ReactNode {
  return (
    <Svg size={props.size ?? 30} {...(props.className !== undefined && { className: props.className })}>
      <circle cx="6" cy="7" r="2.75" />
      <circle cx="18" cy="6" r="2.75" />
      <circle cx="12" cy="18" r="2.75" />
      <path d="m8.7 6.8 6.6-.6" />
      <path d="m7.4 9.3 3.3 6.3" />
      <path d="m16.7 8.4-3.4 7.2" strokeDasharray="2.5 2.5" />
    </Svg>
  )
}

/**
 * Renders a magnifying glass icon for resource search inputs.
 * @param props - icon size and optional class name.
 * @returns a decorative SVG icon.
 */
export function SearchIcon(props: GraphIconProps): ReactNode {
  return (
    <Svg {...props}>
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5" />
    </Svg>
  )
}

/**
 * Renders a circular refresh arrow icon for graph reload controls.
 * @param props - icon size and optional class name.
 * @returns a decorative SVG icon.
 */
export function RefreshIcon(props: GraphIconProps): ReactNode {
  return (
    <Svg {...props}>
      <path d="M20 11a8 8 0 1 0 2 5.3" />
      <path d="M20 4v7h-7" />
    </Svg>
  )
}

/**
 * Renders a viewport framing icon for fit-to-canvas controls.
 * @param props - icon size and optional class name.
 * @returns a decorative SVG icon.
 */
export function FitViewIcon(props: GraphIconProps): ReactNode {
  return (
    <Svg {...props}>
      <path d="M4 9V5a1 1 0 0 1 1-1h4" />
      <path d="M15 4h4a1 1 0 0 1 1 1v4" />
      <path d="M20 15v4a1 1 0 0 1-1 1h-4" />
      <path d="M9 20H5a1 1 0 0 1-1-1v-4" />
      <circle cx="12" cy="12" r="2" />
    </Svg>
  )
}

/**
 * Renders a warning triangle icon for drift banners, truncation notices and errors.
 * @param props - icon size and optional class name.
 * @returns a decorative SVG icon.
 */
export function AlertTriangleIcon(props: GraphIconProps): ReactNode {
  return (
    <Svg {...props}>
      <path d="M10.3 4.3 2.7 17.5a2 2 0 0 0 1.7 3h15.2a2 2 0 0 0 1.7-3L13.7 4.3a2 2 0 0 0-3.4 0Z" />
      <path d="M12 9.5v4" />
      <path d="M12 17h.01" />
    </Svg>
  )
}

/**
 * Renders a close cross icon for inspector drawer dismissal.
 * @param props - icon size and optional class name.
 * @returns a decorative SVG icon.
 */
export function CloseIcon(props: GraphIconProps): ReactNode {
  return (
    <Svg {...props}>
      <path d="m6 6 12 12" />
      <path d="m18 6-12 12" />
    </Svg>
  )
}

/**
 * Renders a document navigation icon for requirement DSL and Markdown jumps.
 * @param props - icon size and optional class name.
 * @returns a decorative SVG icon.
 */
export function ExternalDocIcon(props: GraphIconProps): ReactNode {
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
 * Renders a quote bubble icon for sending graph evidence into chat.
 * @param props - icon size and optional class name.
 * @returns a decorative SVG icon.
 */
export function QuoteIcon(props: GraphIconProps): ReactNode {
  return (
    <Svg {...props}>
      <path d="M5 6h14a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-6l-4 3v-3H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2Z" />
      <path d="M8 10.5h8" />
      <path d="M8 13.5h5" />
    </Svg>
  )
}

/**
 * Renders a verification check icon for triggering relationship review actions.
 * @param props - icon size and optional class name.
 * @returns a decorative SVG icon.
 */
export function SparkCheckIcon(props: GraphIconProps): ReactNode {
  return (
    <Svg {...props}>
      <circle cx="12" cy="12" r="8.5" />
      <path d="m8.5 12.2 2.3 2.3 4.7-4.8" />
    </Svg>
  )
}
