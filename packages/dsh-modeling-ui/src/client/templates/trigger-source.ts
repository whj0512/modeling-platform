/** Offers modeling scenarios only through the native slash menu's pick path. */
import type { InputTriggerPick, InputTriggerSource } from '@deepseek-ai/dsh-client-ui-input-trigger/client'
import type { PromptTemplateSpec } from '@modeling/dsh-modeling-protocol'

interface ScenarioSourceOptions {
  readonly list: (signal: AbortSignal) => Promise<readonly PromptTemplateSpec[]>
  readonly label: (template: PromptTemplateSpec) => string
  readonly section: () => string
  readonly select: (pick: InputTriggerPick, template: PromptTemplateSpec) => boolean
}

function matches(query: string, value: string): boolean {
  let cursor = 0
  for (const char of value.normalize('NFKC').toLowerCase()) {
    if (char === query[cursor]) cursor++
  }
  return cursor === query.length
}

/**
 * Creates a menu-only trigger without native submission adjudication hooks.
 * @param options - catalog reader, locale and guarded pick handler.
 * @returns native slash menu provider.
 */
export function createScenarioTriggerSource(options: ScenarioSourceOptions): InputTriggerSource {
  const cacheMs = 2_000
  let cached: readonly PromptTemplateSpec[] = []
  let freshUntil = 0
  return {
    trigger: '/', name: 'modeling-scenarios', order: 50,
    async candidates(_session, req) {
      if (req.query === '' || Date.now() >= freshUntil) {
        const catalog = await options.list(req.signal)
        req.signal.throwIfAborted()
        cached = catalog
        freshUntil = Date.now() + cacheMs
      }
      const query = req.query.normalize('NFKC').trim().toLowerCase()
      const section = options.section()
      return cached.flatMap((template) => {
        const label = options.label(template)
        return [template.slashName, template.label, label, ...template.aliases].some(value => matches(query, value))
          ? [{ name: template.slashName, label, section, value: template.templateId }] : []
      })
    },
    onPick(pick) {
      if (pick.action !== 'pick') return undefined
      const template = cached.find(item => item.templateId === pick.candidate.value && item.slashName === pick.candidate.name)
      if (template === undefined || !options.select(pick, template)) return undefined
      return 'handled'
    },
  }
}
