/** Checks atomic release visibility, reference safety and published shortcut derivation. */
import { MODELING_ERROR_CODES, workflowDefinitionSchema, workflowReleaseRequestSchema } from '@modeling/dsh-modeling-protocol'
import type { PromptTemplateSpec, WorkflowDefinition, WorkflowId, WorkflowRecord } from '@modeling/dsh-modeling-protocol'
import { describe, expect, it } from 'vitest'

import { ModelingPromptTemplateService } from '../src/templates/template-service.ts'
import { ModelingWorkflowService } from '../src/workflows/workflow-service.ts'
import { projectFixture } from './project-fixture.ts'

function table<K, V>(write: () => void = () => {}) {
  const map = new Map<K, V>()
  return {
    get: (key: K) => map.get(key),
    entries: () => map.entries(),
    put(key: K, value: V) {
      write()
      map.set(key, value)
      return Promise.resolve()
    },
    delete: (key: K) => Promise.resolve(map.delete(key)),
  }
}

function draft(workflowId: string, patch: Partial<WorkflowDefinition> = {}) {
  return workflowDefinitionSchema.parse({
    recordSchemaVersion: 1, workflowId, version: 'draft', label: workflowId, status: 'draft',
    nodes: [{ nodeId: 'review', label: 'Review', kind: 'hitl', request: { kind: 'confirm', summary: 'Review' } }],
    edges: [], exposedContract: { inputs: [], outputs: [], params: {} }, subWorkflowRefs: [], ...patch,
  })
}

function release(definition: WorkflowDefinition, version: string, slashName: string = definition.workflowId) {
  return workflowReleaseRequestSchema.parse({
    definition, version, releaseNotes: 'Acceptance release',
    template: { slashName, label: definition.label, aliases: ['search alias'], immutableGuardrails: ['Project convention'] },
  })
}

async function fixture(write: () => void = () => {}) {
  const workspace = await projectFixture()
  const workflows = table<WorkflowId, WorkflowRecord>(write)
  const versions = table<string, WorkflowDefinition>()
  const specs = table<string, PromptTemplateSpec>()
  const templates = new ModelingPromptTemplateService(specs, workspace.projects, workspace.versions,
    { repoUrl: 'http://localhost:7200', repoId: 'fixture' }, () => [], id => resolveVersion(id))
  const catalog = new ModelingWorkflowService(workflows, versions, templates, () => undefined)
  function resolveVersion(id: WorkflowId): string | undefined {
    return catalog.templateVersion(id)
  }
  return { catalog, templates, workspace }
}

describe('Phase 5 workflow publication', () => {
  it('publishes a stable shortcut with derived slots and blocks modification and referenced deletion', async () => {
    const { catalog, templates, workspace } = await fixture()
    try {
      const definition = draft('child', { exposedContract: { inputs: ['source-markdown'], outputs: ['output.json'], params: {} } })
      const published = await catalog.publishRelease(release(definition, 'v1.1.0'))
      expect(published).toMatchObject({ version: '1.1.0', status: 'published', releaseNotes: 'Acceptance release' })
      expect(templates.list().find(item => item.templateId === 'child')).toMatchObject({
        slashName: 'child', workflowVersion: '1.1.0', userSlots: [{ key: 'source', type: 'file-select' }], expectedArtifacts: ['output.json'],
      })
      await expect(catalog.publishRelease(release(definition, '1.1.0'))).rejects.toMatchObject({ code: MODELING_ERROR_CODES.CONFLICT })
      const parent = draft('parent', { exposedContract: definition.exposedContract, nodes: [{
        kind: 'subworkflow', nodeId: 'child-node', label: 'Child',
        reference: { kind: 'pinned', workflowId: definition.workflowId, version: published.version },
      }] })
      await catalog.publishRelease(release(parent, '1.0.0'))
      expect(catalog.getReferences(definition.workflowId).map(item => item.workflowId)).toEqual(['parent'])
      await expect(catalog.delete(definition.workflowId)).rejects.toMatchObject({ code: MODELING_ERROR_CODES.CONFLICT })
      await expect(catalog.archive(definition.workflowId)).rejects.toMatchObject({ code: MODELING_ERROR_CODES.CONFLICT })
    } finally {
      await workspace.cleanup()
    }
  })

  it('keeps staged records invisible when the publication pointer fails and retries without touching the old release', async () => {
    let fail = false
    const { catalog, templates, workspace } = await fixture(() => {
      if (fail) throw new Error('Publication interrupted')
    })
    try {
      const definition = draft('fixture')
      await catalog.publishRelease(release(definition, '1.0.0', 'previous'))
      const candidate = release(definition, '1.1.0', 'next')
      fail = true
      await expect(catalog.publishRelease(candidate)).rejects.toThrow('Publication interrupted')
      expect(catalog.listVersions(definition.workflowId).map(item => item.version)).toEqual(['1.0.0'])
      expect(() => catalog.getVersion(definition.workflowId, '1.1.0')).toThrow('Workflow version does not exist')
      expect(templates.list().filter(item => item.templateId === 'fixture').map(item => item.slashName)).toEqual(['previous'])
      fail = false
      await catalog.publishRelease(candidate)
      expect(templates.list().filter(item => item.templateId === 'fixture').map(item => item.slashName)).toEqual(['next'])
    } finally {
      await workspace.cleanup()
    }
  })

  it('reports an indirect cycle with the offending stage and distinguishes floating and pinned upgrades', async () => {
    const { catalog, workspace } = await fixture()
    try {
      const leaf = draft('leaf')
      await catalog.publishRelease(release(leaf, '1.0.0'))
      const ref = { kind: 'follow-latest', workflowId: leaf.workflowId } as const
      const branch = draft('branch', {
        nodes: [{ nodeId: 'leaf-node', kind: 'subworkflow', label: 'Leaf', reference: ref }],
      })
      const saved = await catalog.publishRelease(release(branch, '1.0.0'))
      const circular = draft('leaf', {
        nodes: [{ nodeId: 'branch-node', kind: 'subworkflow', label: 'Branch', reference: {
          kind: 'pinned', workflowId: branch.workflowId, version: '1.0.0',
        } }],
      })
      expect(catalog.dryRun(circular)).toContainEqual(expect.objectContaining({
        code: MODELING_ERROR_CODES.WORKFLOW_CYCLE_DETECTED, path: ['leaf', 'branch', 'leaf'],
        nodePath: ['leaf', 'branch-node', 'branch', 'leaf-node'],
      }))
      await expect(catalog.publishRelease(release(circular, '1.1.0'))).rejects.toMatchObject({
        code: MODELING_ERROR_CODES.WORKFLOW_CYCLE_DETECTED,
      })
      await catalog.publishRelease(release({ ...leaf, exposedContract: { inputs: ['required.json'], outputs: [], params: {} } }, '1.1.0'))
      expect(catalog.dryRun(saved)).toContainEqual(expect.objectContaining({
        severity: 'error', message: 'Follow-latest dependency changed its exposed contract',
      }))
      expect(catalog.dryRun({ ...saved, nodes: [{ nodeId: 'leaf-node', kind: 'subworkflow', label: 'Leaf', reference: {
        kind: 'pinned', workflowId: leaf.workflowId, version: '1.0.0',
      } }] })).toEqual([])
    } finally {
      await workspace.cleanup()
    }
  })
})
