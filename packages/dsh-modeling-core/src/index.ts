/** Host plugin entry for modeling workspace, assets, templates and workflows. */
import type { Context } from '@deepseek-ai/cordis'
// Adds the native Agent registry to Cordis.
import type {} from '@deepseek-ai/dsh-agent'
// Adds the Host Connection service type to Cordis.
import type {} from '@deepseek-ai/dsh-client-connection'
import { dshHomePath } from '@deepseek-ai/dsh-home-paths'
import { SessionId } from '@deepseek-ai/dsh-session/types'
// Adds the persisted Session header resolver to Cordis.
import type {} from '@deepseek-ai/dsh-session-persistence'
// Adds the live Host settings registry to Cordis.
import type {} from '@deepseek-ai/dsh-settings'
// Adds the native Skill registry and catalog change notification to Cordis.
import type {} from '@deepseek-ai/dsh-skill'
// Adds the native child activation service to Cordis.
import type {} from '@deepseek-ai/dsh-subagent'
// Adds the native monotonic Tool guard to Cordis.
import type {} from '@deepseek-ai/dsh-tools'
import { graphdbConfigSchema } from '@modeling/dsh-modeling-protocol'
import type { ProjectId } from '@modeling/dsh-modeling-protocol'
import { z } from 'zod'

import { ModelingArtifactAggregator } from './artifacts/aggregator-service.ts'
import { ModelingDomainPackRegistry, registerDomainPackRoutes } from './domain-packs/registry.ts'
import { GraphdbAdminService } from './ontology-graph/graphdb-admin-service.ts'
import type { GraphdbSchemaSource } from './ontology-graph/graphdb-admin-service.ts'
import { GraphdbG6Service } from './ontology-graph/graphdb-g6-service.ts'
import { managedPath } from './projects/path-safety.ts'
import { fileStatus } from './projects/workspace-files.ts'
import { ProjectVersionStore } from './projects/version-store.ts'
import { ModelingWorkspaceGuard } from './projects/workspace-guard.ts'
import { ModelingSkillCatalogService } from './skills/catalog-service.ts'
import { openModelingDomains } from './storage/domains.ts'
import { ModelingPromptTemplateService } from './templates/template-service.ts'
import { registerDslRoutes } from './transport/dsl-routes.ts'
import { registerGraphRoutes } from './transport/graph-routes.ts'
import { registerProjectRoutes } from './transport/project-routes.ts'
import { registerArtifactRoutes } from './transport/resource-stream.ts'
import { ModelingHostTransport, registerHealthChecks } from './transport/rpc-bridge.ts'
import { bindNativeSkillSync, registerSkillRoutes } from './transport/skill-routes.ts'
import { registerTemplateRoutes } from './transport/template-routes.ts'
import { registerBaselineUpload, registerSkillUpload } from './transport/upload-routes.ts'
import { registerWorkflowRoutes } from './transport/workflow-routes.ts'
import { graphdbToolGuard } from './tools/graphdb-guard-hook.ts'
import { registerRunWorkflowTool } from './tools/run-workflow-tool.ts'
import { builtinWorkflows, builtinWorkflowVariants } from './workflows/builtin-workflows.ts'
import { HarnessWorkflowRuntime } from './workflows/harness-runtime.ts'
import { ModelingHitlAuthorization } from './workflows/hitl-auth.ts'
import { ModelingWorkflowEngine } from './workflows/workflow-engine.ts'
import { ModelingWorkflowService } from './workflows/workflow-service.ts'

export type { ModelingWorkflows } from './workflows/workflow-service.ts'

/** Cordis diagnostic name for the Host plugin. */
export const name = 'modeling-core'
/** Services required on the Host before activation. */
export const inject = [
  'storageDomain', 'connection', 'tools', 'workingDirectory', 'skills', 'sessions', 'sessionPersistence', 'agents', 'subagents', 'settings',
]

/** Retention settings for workspace version history. */
export const Config = z.object({
  retainRecentRuns: z.int().nonnegative().default(20),
  defaultGraphdb: graphdbConfigSchema.default({ repoUrl: 'http://localhost:7200', repoId: 'requirement' }),
  graphdbQueryTimeoutMs: z.int().positive().max(2_147_483_647).default(10_000),
  maxConcurrency: z.int().positive().default(3),
  maxRetries: z.int().nonnegative().default(2),
}).prefault({}).readonly()

const nativeLimits = z.object({ maxActiveSubagents: z.int().positive() })

function nativeChildLimit(ctx: Context): number {
  const descriptor = ctx.settings.describe({ redactSecrets: true }).find(entry => entry.ns === 'subagent')
  const limits = nativeLimits.safeParse(descriptor?.value)
  return limits.success ? limits.data.maxActiveSubagents : 8
}

/**
 * Opens modeling persistence and attaches authenticated routes and the native Tool guard.
 * @param ctx - context supplied by Harness Host.
 * @param config - validated retention and template defaults.
 */
export function apply(ctx: Context, config: z.infer<typeof Config>): void {
  const transport = new ModelingHostTransport(ctx, ctx.connection)
  let workflows: ModelingWorkflowService | undefined
  let assertProjectIdle: ((projectId: ProjectId) => void) | undefined
  registerHealthChecks(transport)
  openModelingDomains(ctx, undefined, async function* (domain) {
    const activeWorkflows = workflows
    const catalog = new ModelingSkillCatalogService(
      domain.table('folders'), domain.table('skill_meta'), ctx.skills, dshHomePath('skills'),
      (error) => { ctx.logger.error('Modeling Skill catalog failed', { error }) },
      names => activeWorkflows?.findReferences(names) ?? [],
    )
    yield () => catalog.close()
    await bindNativeSkillSync(ctx, catalog)
    registerSkillRoutes(transport, catalog)
    registerSkillUpload(transport, catalog)
  }, async function* (projects, tables) {
    const versions = new ProjectVersionStore(projects, config.retainRecentRuns)
    const graph = new GraphdbG6Service(projects, versions, config.defaultGraphdb, config.graphdbQueryTimeoutMs)
    const graphAdmin = new GraphdbAdminService(async (signal) => {
      const skill = await ctx.skills.get('graphdb-upload', { signal })
      if (skill?.resourceBase?.kind !== 'directory') return []
      const sources: GraphdbSchemaSource[] = []
      for (const name of ['requirement-ontology.ttl', 'requirement-shapes.ttl']) {
        const path = managedPath(skill.resourceBase.path, 'scripts/ontology/' + name)
        if ((await fileStatus(path))?.isFile() === true) sources.push({ name, path })
      }
      return sources
    })
    const artifacts = new ModelingArtifactAggregator(projects, versions, graph)
    const domainPacks = new ModelingDomainPackRegistry(projects)
    ctx.effect(() => ctx.provide('modelingDomainPacks', domainPacks), 'modeling-domain-packs: extension service')
    const guard = new ModelingWorkspaceGuard(projects, ctx.workingDirectory)
    ctx.effect(() => ctx.tools.guard(guard.check), 'modeling-core: original baseline guard')
    registerProjectRoutes(transport, projects, versions, config, (projectId) => { assertProjectIdle?.(projectId) })
    registerBaselineUpload(transport, versions)
    const templates = new ModelingPromptTemplateService(
      tables.templates.table('templates'), projects, versions, config.defaultGraphdb, () => workflows?.extensionTemplates() ?? [],
      id => workflows?.templateVersion(id),
    )
    await templates.seed()
    registerTemplateRoutes(transport, templates, async (value, signal) => {
      const id = SessionId(value)
      return ctx.sessions.get(id)?.header ?? (await ctx.sessionPersistence.stat(id, { signal }))?.header
    })

    const existingSkills = new Set((await ctx.skills.list()).map(skill => skill.name))
    const refreshSkills = async () => {
      const current = await ctx.skills.list()
      existingSkills.clear()
      for (const skill of current) existingSkills.add(skill.name)
    }
    ctx.effect(() => ctx.on('skills/change', () => {
      void refreshSkills().catch((error: unknown) => { ctx.logger.error(error) })
    }), 'modeling-workflows: native Skill presence')
    const metadata = tables.skills.table('skill_meta')
    const lookup = (skill: Parameters<typeof metadata.get>[0]) => {
      const value = metadata.get(skill)
      return existingSkills.has(skill) && value?.status === 'active' ? value : undefined
    }
    const service = new ModelingWorkflowService(tables.workflows.table('workflows'), tables.workflows.table('versions'), templates, lookup)
    workflows = service
    ctx.effect(() => ctx.provide('modelingWorkflows', service), 'modeling-workflows: extension service')
    await service.seed(builtinWorkflows, builtinWorkflowVariants)
    const auth = new ModelingHitlAuthorization(projects)
    const runtime = new HarnessWorkflowRuntime(
      ctx, projects, versions, guard, auth, config.defaultGraphdb, lookup, () => nativeChildLimit(ctx),
    )
    ctx.effect(
      () => service.registerGateEvaluator('itemizer-chunks-valid', gateContext => runtime.validateChunksGate(gateContext)),
      'modeling-workflows: itemizer chunks gate',
    )
    const engine = new ModelingWorkflowEngine(tables.runs.table('runs'), service, projects, auth, runtime, config)
    assertProjectIdle = (projectId) => { engine.assertProjectIdle(projectId) }
    yield async () => { assertProjectIdle = undefined; await engine.close(); await runtime.close() }
    await engine.restore()
    registerDslRoutes(transport, projects)
    registerGraphRoutes(transport, graph, graphAdmin)
    registerArtifactRoutes(transport, artifacts, engine)
    registerDomainPackRoutes(transport, domainPacks)
    runtime.bind(() => { engine.refreshCapacity() })
    ctx.effect(() => ctx.on('settings/document-updated', (namespace) => {
      if (namespace === 'subagent') engine.refreshCapacity()
    }), 'modeling-workflows: native subagent quota')
    ctx.effect(() => ctx.tools.guard(graphdbToolGuard), 'modeling-workflows: GraphDB Tool guard')
    registerWorkflowRoutes(transport, service, engine)
    registerRunWorkflowTool(ctx, engine)
  })
}
