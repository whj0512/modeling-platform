/** Dispatches only the four read-only visual model projections. */
import { assertNever } from '@modeling/dsh-modeling-protocol'
import type { DslDimension, dslToGraphResponseSchema } from '@modeling/dsh-modeling-protocol'
import type { z } from 'zod'
import { projectError } from '../projects/path-safety.ts'
import { convertDialogMap } from './dialogmap-converter.ts'
import { convertEnvironment } from './environment-converter.ts'
import { convertScenario } from './scenario-converter.ts'
import { convertStatechart } from './statechart-converter.ts'

/**
 * Projects editor text for immediate visualization.
 * @param dimension - selected model family.
 * @param text - source text.
 * @param environment - required Environment DSL for a scenario.
 * @returns the typed graph without rewriting source text.
 */
export function dslToGraphJson(dimension: DslDimension, text: string, environment?: string): z.infer<typeof dslToGraphResponseSchema> {
  const warnings: readonly string[] = []
  switch (dimension) {
    case 'IBD': return { dimension, graphJson: convertEnvironment(text), warnings }
    case 'ESD':
      if (environment === undefined) throw projectError('ENVIRONMENT_DSL_REQUIRED', 'External scenarios require Environment.dsl')
      return { dimension, graphJson: convertScenario(text, convertEnvironment(environment)), warnings }
    case 'SC': return { dimension, graphJson: convertStatechart(text), warnings }
    case 'UI': return { dimension, graphJson: convertDialogMap(text), warnings }
    default: return assertNever(dimension)
  }
}
