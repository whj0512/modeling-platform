/** Path-first dimension detection with a conservative root declaration fallback. */
import type { DslDimension } from '@modeling/dsh-modeling-protocol'

/**
 * Identifies the model without validating its grammar.
 * @param path - decoded document path.
 * @param text - UTF-8 source.
 * @returns dimension or null for an unrecognized document.
 */
export function detectDimension(path: string, text: string): DslDimension | null {
  const normalized = path.replaceAll('\\', '/')
  if (/(^|\/)Environment\.dsl$/i.test(normalized)) return 'IBD'
  if (/(^|\/)ExternalScenarios\/[^/]+\.dsl$/i.test(normalized)) return 'ESD'
  if (/(^|\/)Statecharts\/[^/]+\.dsl$/i.test(normalized)) return 'SC'
  if (/(^|\/)DialogMaps\/[^/]+\.dsl$/i.test(normalized)) return 'UI'
  const root = text.replace(/^(?:\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\/)*/u, '')
  if (/^Environment\s*\{/.test(root)) return 'IBD'
  if (/^Scenario\s/.test(root)) return 'ESD'
  if (/^Statechart\s/.test(root)) return 'SC'
  return /^DialogMap\s/.test(root) ? 'UI' : null
}
