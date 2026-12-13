/** Inputs shared by document and embedded DSL views. */
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { DslDimension, ProjectId } from '@modeling/dsh-modeling-protocol'
import type { ModelingClientTransport } from '@modeling/dsh-modeling-ui/client/transport'
import type { ElementSummary } from './flow/strategies/types.ts'

/** Localized controls shared by the two surfaces. */
export type Translate = PropsLocale<'modelingFiles'>['t']
/** A text or graph selection, without a dependency on a specific composer. */
export interface SelectionContext extends ElementSummary {
  readonly filePath: string
  readonly dimension: DslDimension
}

/** One version of a file read through the native document or workspace provider. */
export interface DslDocument {
  readonly projectId?: ProjectId
  readonly filePath: string
  readonly text: string
  readonly sha256: string
  readonly readOnly: boolean
  readonly dimension: DslDimension
}

/** Host services used by a mounted editor. */
export interface DslServices {
  readonly transport: Pick<ModelingClientTransport, 'call'>
  readonly t: Translate
  readonly signal: AbortSignal
}
