/** Maps builtin template, slot and authorization copy to the registered locale dictionary. */
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { PromptTemplateSpec } from '@modeling/dsh-modeling-protocol'

type Translate = PropsLocale<'modeling'>['t']
type Key = Parameters<Translate>[0]
const titles = {
  'model-itemize': 'scenarioItemize', 'model-itemize-diff': 'scenarioItemizeDiff', 'model-feature': 'scenarioFeature',
  'model-check-relations': 'scenarioRelations', 'model-dsl-align': 'scenarioAlign', 'model-gen-testcase': 'scenarioTestcase',
  'model-dsl-to-ttl': 'scenarioTtl', 'model-graphdb-upload': 'scenarioUpload', 'model-ontology-infer': 'scenarioInfer',
  'model-relations-query': 'scenarioQuery',
} as const
const fields: Readonly<Partial<Record<string, Key>>> = {
  sourceDoc: 'scenarioSource', mineruMd: 'scenarioMineru', newSourceDoc: 'scenarioNewSource', newMineruMd: 'scenarioNewMineru',
  featureMdPaths: 'scenarioFeatureSlot', featureMdPath: 'scenarioFeatureSlot', featureDir: 'scenarioFeatureDir',
  focusIssues: 'scenarioFocus', outputTtlPath: 'scenarioOutput', ttlPath: 'scenarioTtlInput', repoUrl: 'scenarioRepoUrl',
  repoId: 'scenarioRepoId', explicitAuth: 'scenarioConfirm',
}

/**
 * Gets the localized display name for a builtin or the publisher's workflow title.
 * @param template - catalog entry.
 * @param t - current modeling translator.
 * @returns menu and dock title.
 */
export function templateTitle(template: PromptTemplateSpec, t: Translate): string {
  const key = Object.entries(titles).find(([id]) => id === template.templateId)?.[1]
  return template.source === 'builtin' && key !== undefined ? t(key) : template.label
}

/**
 * Gets the display name for one template field.
 * @param template - owning template.
 * @param slot - declared slot.
 * @param t - current modeling translator.
 * @returns field label.
 */
export function slotTitle(template: PromptTemplateSpec, slot: PromptTemplateSpec['userSlots'][number], t: Translate): string {
  const key = Object.hasOwn(fields, slot.key) ? fields[slot.key] : undefined
  return template.source === 'builtin' && key !== undefined ? t(key) : slot.label
}
