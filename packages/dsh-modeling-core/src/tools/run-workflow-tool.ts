/** Connects standard native tool calls to durable workflow invocations. */
import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { runWorkflowToolInputSchema, workflowRunSummarySchema } from '@modeling/dsh-modeling-protocol'

import { pathKey, projectError, workspaceRootPath } from '../projects/path-safety.ts'
import { summarizeWorkflowRun } from '../workflows/workflow-engine.ts'
import type { ModelingWorkflowEngine } from '../workflows/workflow-engine.ts'

/**
 * Exposes the workflow through the normal Harness Tool log.
 * @param ctx - Host Tool owner.
 * @param engine - durable workflow dispatcher.
 */
export function registerRunWorkflowTool(ctx: Context, engine: ModelingWorkflowEngine): void {
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'modeling_run_workflow',
    description: 'Run a published modeling workflow in the current workspace. Use the requested workflow ID and supplied parameters.',
    parameters: {
      workflowId: { type: 'string', required: true },
      workspaceRoot: { type: 'string', required: true },
      version: { type: 'string' },
      input: { type: 'json' },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    async execute(args, exec) {
      const input = runWorkflowToolInputSchema.parse(args)
      const agent = exec.agent
      if (agent === undefined || agent.session.header.origin === 'subagent') {
        throw projectError('AUTHORIZATION_REQUIRED', 'Only the Root Session can start a modeling workflow')
      }
      const root = agent.session.header.cwd ?? ctx.workingDirectory.get(agent.session)
      if (pathKey(workspaceRootPath(root)) !== pathKey(workspaceRootPath(input.workspaceRoot))) {
        throw projectError('INVALID_INPUT', 'Workflow workspace must match the Root Session')
      }
      const result = await engine.startRun(input, agent.id, exec.callId, exec.signal)
      return JSON.stringify(workflowRunSummarySchema.parse(summarizeWorkflowRun(result)))
    },
  })), 'modeling-workflows: standard workflow tool')
}
