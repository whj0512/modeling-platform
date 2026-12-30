/** Exercise the actual repository checks on source text without loading the fixtures. */
import { describe, expect, it } from 'vitest'
import { sourceIssues } from '../../../scripts/invariant-rules.ts'

const ui = 'packages/dsh-modeling-ui/src/client/view.tsx'
const core = 'packages/dsh-modeling-core/src/index.ts'
const protocol = 'packages/dsh-modeling-protocol/src/index.ts'
const extension = 'examples/dsh-modeling-sample-ext/src/client/index.ts'
const test = 'packages/dsh-modeling-ui/tests/example.client.spec.ts'

describe('Workspace invariant scanner', () => {
  it.each([
    [protocol, 'import type { Stats } from \'fs\'', 'Node dependency'],
    [protocol, 'type Props = import(\'react\').ReactNode', 'React dependency'],
    [core, 'export * from \'@modeling/dsh-modeling-ui\'', 'Forbidden modeling dependency'],
    [core, 'import(\'../../dsh-modeling-ui/src/index.ts\')', 'cross-package'],
    [core, 'import(\'nodegit\')', 'INV-11'],
    [core, 'spawn(\'git.exe\', [\'status\'])', 'INV-11'],
    [core, 'ctx.connection.rpc.handle(\'/modeling\', handler)', 'Forbidden call'],
    [core, 'ctx.effect(() => ctx.connection.rpc[\'intercept\'](\'/api\', handler))', 'Forbidden call'],
    [core, 'this.connection.fetch.register(route)', 'INV-12'],
    [core, 'ctx.effect(ctx.tools.guard(check))', 'INV-12'],
    [core, 'ctx.userQuestions.ask(question)', 'INV-07'],
    [core, 'ctx.skills.registerProvider(custom)', 'INV-04'],
    [core, 'ctx.systemPrompt.tools(custom)', 'INV-06'],
    [core, 'import { writeFile as replace } from \'node:fs/promises\'', 'INV-11'],
    [ui, 'import { View } from \'./View\'', 'Missing source extension'],
    [ui, 'ctx.sidebarRightTabs.register(tab)', 'INV-12'],
    [core, 'const code = \'modeling/invalid-input\'', 'MODELING_ERROR_CODES'],
    [core, 'import vm from \'node:vm\'', 'INV-09'],
    [core, 'appendPluginRecord(record)', 'Forbidden call'],
    [extension, 'ctx.modelingVisualizers.register(spec)', 'INV-12'],
    [extension, 'ctx.remote.$on(event, handler)', 'Forbidden call'],
    [ui, 'globalThis[\'fetch\'](url)', 'Direct Client fetch'],
    [ui, 'const slot = \'conversation.input.left\'', 'INV-06'],
    [ui, 'const slot = \'@modeling/tab-graph\'', 'INV-10'],
    [ui, 'const slot = \'@modeling/tab-skills\'', 'INV-05'],
    [ui, 'const event = \'modeling-workflow/step\'', 'INV-02'],
    [test, 'it.skip(\'case\', run)', 'skipped test'],
    [test, 'describe.only(\'suite\', run)', 'Focused'],
    [test, 'test.concurrent.skip(\'case\', run)', 'skipped test'],
    [test, 'const props = (input as unknown) as Props', 'Double assertion'],
    [test, 'void onChild(id)', 'rejection'],
    [ui, 'export default function View() {}', 'named exports'],
  ])('reports %s for %s', (path, code, rule) => {
    const issues = sourceIssues(path, '// fixture\n' + code)
    expect(issues).toEqual([expect.stringContaining(path + ':2 ')])
    expect(issues[0]).toContain(rule)
  })

  it.each([
    [protocol, 'import { z } from \'zod\''],
    [core, 'import { readFile } from \'node:fs/promises\''],
    [core, 'import { writeFileAtomic } from \'@deepseek-ai/dsh-atomic-write\''],
    [ui, '// ctx.slots.register(bad)\nconst help = \'fetch(url)\''],
    [ui, 'ctx.effect(() => ctx.slots.register(slot), \'ui: register\')'],
    [core, 'this.ctx.effect(() => this.connection.fetch.register(route))'],
    [extension, 'ctx.effect(() => ctx.modelingVisualizers.register(spec))'],
    [test, 'void onChild(id).catch(reportError)'],
    [test, 'const response = await fetch(url)'],
    ['packages/dsh-modeling-ui/src/client/transport/client.ts', 'globalThis.fetch(url)'],
  ])('allows %s with %s', (path, code) => {
    expect(sourceIssues(path, code)).toEqual([])
  })
})
