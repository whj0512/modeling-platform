/** REG-01 verifies path admission and the native monotonic Guard lifecycle. */
import { createHash } from 'node:crypto'
import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import ToolsService from '@deepseek-ai/dsh-tools'
import type { ToolGuard } from '@deepseek-ai/dsh-tools'
import { baselineIdSchema, MODELING_ERROR_CODES } from '@modeling/dsh-modeling-protocol'
import { describe, expect, it } from 'vitest'

import { ModelingWorkspaceGuard } from '../src/projects/workspace-guard.ts'
import { projectFixture } from './project-fixture.ts'

const code = MODELING_ERROR_CODES.ORIGINAL_BASELINE_IMMUTABLE
const digest = async (path: string) => createHash('sha256').update(await readFile(path)).digest('hex')

describe('REG-01 native baseline guard', () => {
  it('denies protected writes synchronously, resists directory aliases and clears on unload', async () => {
    const fixture = await projectFixture()
    const { root, projects, projectId, versions, signal } = fixture
    const ctx = new Context()
    ctx.reflect.provide('systemPrompt', { tools: () => () => {} })
    const tools = ctx.plugin(ToolsService)
    await tools.await()
    try {
      const feature = join(root, '4在线音乐')
      const entry = join(feature, '需求.md')
      const pdf = join(root, '原文.pdf')
      await mkdir(feature)
      await writeFile(entry, '原文摘要')
      await writeFile(pdf, 'PDF bytes')
      await versions.archiveBaseline(projectId, baselineIdSchema.parse('v1'), ['4在线音乐/需求.md', '原文.pdf'], signal)
      const before = await Promise.all([digest(entry), digest(pdf)])
      await symlink(feature, join(root, 'alias'), 'junction')
      const guard = new ModelingWorkspaceGuard(projects, { defaultDirectory: root, get: () => root })
      const plugin = ctx.plugin({ inject: ['tools'], apply(pluginCtx: Context) {
        pluginCtx.effect(() => pluginCtx.tools.guard(guard.check))
      } })
      await plugin.await()

      type Invocation = Parameters<ToolGuard>[0]
      // Harness supplies transport identity during dispatch. The guard consumes only these fields.
      const check = (name: string, args: unknown) => guard.check({ name, arguments: args, signal } as Invocation)
      let dispatched = 0
      const disposeWriter = ctx.tools.register({
        name: 'write', description: 'Writer lifecycle fixture',
        parameters: { type: 'object', properties: { file_path: { type: 'string' } }, required: ['file_path'] },
        output: { schema: { type: 'string' }, render: () => [{ type: 'text', text: 'written' }] },
        execute: () => { dispatched++; return Promise.resolve('written') },
      })
      const run = () => ctx.tools.execute({ name: 'write', callId: 'guard-regression' as Invocation['callId'], arguments: { file_path: entry }, signal })
      const denied = await run()
      const reason = denied.content[0]
      expect(reason?.type === 'text' ? reason.text : '').toContain(code)
      expect(dispatched).toBe(0)

      for (const name of ['write', 'edit', 'str_replace_editor']) {
        for (const path of [entry, pdf, join(root, '.modeling/snapshots/x.json')]) {
          expect(check(name, { path, command: 'str_replace' })).toContain(code)
        }
      }
      expect(check('write', { file_path: '4在线音乐/../原文.pdf' })).toContain(code)
      expect(check('edit', { file_path: 'alias/需求.md' })).toContain(code)
      expect(check('move_file', { path: feature, destination: join(root, 'new-feature') })).toContain(code)
      expect(check('write', { file_path: '4在线音乐/Environment.dsl' })).toBeUndefined()
      expect(check('str_replace_editor', { path: entry, command: 'view' })).toBeUndefined()
      await guard.withItemizationWriteLease(projectId, () => {
        expect(check('write', { file_path: entry })).toBeUndefined()
        expect(check('write', { file_path: '.modeling/snapshots/x.json' })).toContain(code)
        return Promise.resolve()
      })
      expect(check('write', { file_path: entry })).toContain(code)
      expect(await Promise.all([digest(entry), digest(pdf)])).toEqual(before)
      await plugin.dispose()
      await run()
      expect(dispatched).toBe(1)
      disposeWriter()
    } finally {
      await tools.dispose()
      await fixture.cleanup()
    }
  })
})
