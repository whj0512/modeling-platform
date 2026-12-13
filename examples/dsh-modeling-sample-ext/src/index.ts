/** Demonstrates a disposable Host evaluator and a published manual workflow. */
import type { Context } from '@deepseek-ai/cordis'
// Adds the modeling workflow extension API.
import type {} from '@modeling/dsh-modeling-core'
import { workflowDefinitionSchema } from '@modeling/dsh-modeling-protocol'

/** Dependencies owned by the installed platform. */
export const inject = ['modelingWorkflows']

/** @param ctx - sample Host scope. */
export function apply(ctx: Context): void {
  const evaluatorId = 'sample-success'
  ctx.effect(() => ctx.modelingWorkflows.registerGateEvaluator(evaluatorId, ({ exitCode, signal }) => {
    signal.throwIfAborted()
    return Promise.resolve({ passed: exitCode === 0, details: { exitCode: exitCode ?? null } })
  }), 'modeling-sample: exit status gate')
  ctx.effect(() => ctx.modelingWorkflows.registerWorkflowTemplate({
    definition: workflowDefinitionSchema.parse({
      recordSchemaVersion: 1, workflowId: 'sample-review', version: '1.0.0', status: 'published', label: 'Sample review',
      exposedContract: { inputs: [], outputs: [], params: {} }, subWorkflowRefs: [],
      nodes: [
        { kind: 'skill', nodeId: 'query', label: 'Read relationships', skillName: 'relations-query' },
        { kind: 'gate', nodeId: 'verify', label: 'Check status', rule: { kind: 'custom-evaluator', evaluatorId } },
      ],
      edges: [{ fromNodeId: 'query', toNodeId: 'verify' }],
    }),
  }), 'modeling-sample: manual workflow')
}
