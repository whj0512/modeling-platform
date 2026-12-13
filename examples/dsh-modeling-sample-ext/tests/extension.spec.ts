/** Host and Client contributions follow identical Cordis plugin lifetimes. */
import { Context } from '@deepseek-ai/cordis'
import { expect, it, vi } from 'vitest'
import type { ModelingVisualizerSpec } from '@modeling/dsh-modeling-visualizers/client'
import { apply } from '../src/index.ts'
import { apply as client } from '../src/client/index.ts'

it('hot installs and removes the viewer, gate, workflow and dictionary twice', async () => {
  const ctx = new Context()
  const remove = vi.fn()
  const register = vi.fn((_spec: ModelingVisualizerSpec) => remove)
  const registerGateEvaluator = vi.fn(() => remove)
  const registerWorkflowTemplate = vi.fn(() => remove)
  ctx.reflect.provide('modelingWorkflows', { registerGateEvaluator, registerWorkflowTemplate })
  ctx.reflect.provide('modelingVisualizers', { register })
  ctx.reflect.provide('locale', { register: () => remove })
  for (let i = 0; i < 2; i++) {
    const host = ctx.plugin(apply)
    const browser = ctx.plugin(client)
    await Promise.all([host.await(), browser.await()])
    expect(register.mock.calls[i]?.[0].match('report.json', { sampleReport: 'ok' })).toBe(true)
    expect(register.mock.calls[i]?.[0].match('requirements.json', {})).toBe(false)
    expect(registerGateEvaluator).toHaveBeenCalledWith('sample-success', expect.any(Function))
    expect(registerWorkflowTemplate).toHaveBeenCalledWith(expect.objectContaining({
      definition: expect.objectContaining({ workflowId: 'sample-review', status: 'published' }),
    }))
    await Promise.all([browser.dispose(), host.dispose()])
    expect(remove).toHaveBeenCalledTimes(4 * (i + 1))
  }
})
