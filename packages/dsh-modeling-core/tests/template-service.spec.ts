/** Verifies Phase 3 against the native chunks index, storage and workspace boundaries. */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { MODELING_ERROR_CODES, promptTemplateSpecSchema, templateInputUploadQuerySchema } from '@modeling/dsh-modeling-protocol'
import type { PromptTemplateSpec, TemplateCompileDraft } from '@modeling/dsh-modeling-protocol'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { ModelingPromptTemplateService } from '../src/templates/template-service.ts'
import { builtinWorkflows } from '../src/workflows/builtin-workflows.ts'
import { projectFixture } from './project-fixture.ts'

const feature = '3.1在线音乐/3.1在线音乐.md'
const repo = { repoUrl: 'http://localhost:7200', repoId: 'fixture' }
const scenarios = [
  ['model-itemize', { sourceDoc: 'requirements.pdf', mineruMd: 'mineru.md' }, '不得根据目录层级推断包含关系', 'project_relation_seed'],
  ['model-itemize-diff', { newSourceDoc: 'requirements.pdf', newMineruMd: 'mineru.md' }, '不得覆盖旧版本产物', '新增、删除、改名'],
  ['model-feature', { featureMdPaths: [feature] }, '不得修改原始需求 Markdown', 'requirement_testcase_map.json'],
  ['model-check-relations', { featureMdPath: feature }, '不得根据同名信号、目录关系或领域常识新增依赖', 'relation_delta.json'],
  ['model-dsl-align', { featureDir: '3.1在线音乐' }, '不得删除业务条件换取语法通过', 'completion_plan.md'],
  ['model-gen-testcase', { featureDir: '3.1在线音乐' }, 'partial/missing', 'requirement_dsl_map.json'],
  ['model-dsl-to-ttl', {}, '不连接、不上传、不修改 GraphDB', 'output'],
  ['model-graphdb-upload', { ...repo, ttlPath: 'output/project.ttl', explicitAuth: true }, '仅追加该 ABox；严禁清库', 'SHACL 验证结果'],
  ['model-ontology-infer', { ...repo, explicitAuth: true }, 'relationSource、relationTarget、isInferred=true、subtype 和 evidence', '写冲突'],
  ['model-relations-query', {}, '纯只读，不上传、不推理、不修改仓库', '证据、置信度与统计'],
] satisfies readonly (readonly [string, TemplateCompileDraft['slots'], string, string])[]

describe('Phase 3 template compilation', () => {
  let fixture: Awaited<ReturnType<typeof projectFixture>>
  let records: Map<string, PromptTemplateSpec>
  let service: ModelingPromptTemplateService

  beforeEach(async () => {
    fixture = await projectFixture()
    records = new Map()
    service = new ModelingPromptTemplateService({
      get: key => records.get(key),
      entries: () => records.entries(),
      delete(key) {
        return Promise.resolve(records.delete(key))
      },
      put(key, value) {
        records.set(key, value)
        return Promise.resolve()
      },
    }, fixture.projects, fixture.versions, repo)
    await mkdir(join(fixture.root, '3.1在线音乐'))
    await mkdir(join(fixture.root, 'output'))
    await Promise.all([
      writeFile(join(fixture.root, 'requirements.pdf'), 'Fixture document'),
      writeFile(join(fixture.root, 'mineru.md'), '# Legacy original'),
      writeFile(join(fixture.root, feature), '# 在线音乐'),
      writeFile(join(fixture.root, 'output/project.ttl'), '<urn:a> <urn:b> <urn:c> .'),
      writeFile(join(fixture.root, 'chunks.json'), JSON.stringify({
        chunks: [
          { chunk_type: 'system_overview', title: '系统概述' },
          { chunk_type: 'functional_requirement', title: '在线音乐原文', canonical_function_name: '在线音乐', source_relative_path: feature },
          { chunk_type: 'functional_requirement', title: '未落盘', source_relative_path: 'missing.md' },
        ],
      })),
    ])
    await service.seed()
  })

  afterEach(async () => { await fixture.cleanup() })

  it('prepares itemization and ontology workflow inputs and enforces slot constraints independently', async () => {
    for (const { definition, template } of builtinWorkflows) {
      if (template === undefined) continue
      await service.publishWorkflowTemplate(template)
      if (definition.workflowId === 'wf-3') {
        const compiled = await service.compileAndPreparePrompt({
          templateId: 'wf-3', workspaceRoot: fixture.root,
          slots: { repoUrl: 'http://10.0.0.5:7200', repoId: 'custom_repo' },
        }, true, fixture.signal)
        expect(compiled.prompt).toContain('"workflowId": "wf-3"')
        expect(compiled.prompt).toContain('"repoUrl": "http://10.0.0.5:7200"')
        expect(compiled.prompt).toContain('"repoId": "custom_repo"')
        continue
      }
      const draft = { templateId: template.templateId, workspaceRoot: fixture.root, slots: {
        sourceDoc: 'requirements.pdf', mineruMd: 'mineru.md',
      } }
      const compiled = await service.compileAndPreparePrompt(draft, true, fixture.signal)
      expect(compiled.prompt).toContain('"workflowId": "' + template.templateId + '"')
      expect(compiled.prompt).toContain('"sourceDoc": ' + JSON.stringify(join(fixture.root, 'requirements.pdf')))
      expect(compiled.prompt).toContain('"mineruMd": ' + JSON.stringify(join(fixture.root, 'mineru.md')))
      await expect(service.compilePreview({
        ...draft, slots: { sourceDoc: 'mineru.md', mineruMd: 'requirements.pdf' },
      }, fixture.signal)).rejects.toMatchObject({ code: MODELING_ERROR_CODES.INVALID_INPUT })
    }
  })

  it.each(scenarios)('compiles %s with its fixed scope and outputs', async (templateId, slots, constraint, output) => {
    const draft = { templateId, workspaceRoot: fixture.root, slots }
    const preview = await service.compilePreview(draft, fixture.signal)
    const prepared = await service.compileAndPreparePrompt(draft, true, fixture.signal)
    expect(prepared).toEqual(preview)
    expect(prepared.prompt).toContain(constraint)
    expect(prepared.prompt).toContain(output)
    expect(prepared.prompt).toContain('自动上下文')
    expect(prepared.prompt).toContain('任务目标与槽位')
    expect(prepared.prompt).toContain('不可变约束')
    expect(service.list()).toHaveLength(10)
    expect(records.size).toBe(10)
  })

  it.each(['model-graphdb-upload', 'model-ontology-infer'])('requires literal true and a root session for %s', async (templateId) => {
    for (const slots of [{}, { explicitAuth: false }, { explicitAuth: 'true' }]) {
      const draft = { templateId, workspaceRoot: fixture.root, slots }
      await expect(service.compilePreview(draft, fixture.signal)).rejects.toMatchObject({
        code: MODELING_ERROR_CODES.EXPLICIT_AUTH_REQUIRED,
      })
      await expect(service.compileAndPreparePrompt(draft, true, fixture.signal)).rejects.toMatchObject({
        code: MODELING_ERROR_CODES.EXPLICIT_AUTH_REQUIRED,
      })
    }
    const draft = { templateId, workspaceRoot: fixture.root, slots: { explicitAuth: true, ...repo, ...(
      templateId === 'model-graphdb-upload' ? { ttlPath: 'output/project.ttl' } : {}
    ) } }
    await expect(service.compileAndPreparePrompt(draft, false, fixture.signal)).rejects.toMatchObject({
      code: MODELING_ERROR_CODES.EXPLICIT_AUTH_REQUIRED,
    })
    const compiled = await service.compileAndPreparePrompt(draft, true, fixture.signal)
    expect(compiled.prompt).toContain('我明确授权')
    expect(compiled.prompt).toContain('一次性 Token')
    expect(compiled.prompt).not.toMatch(/^\/(?:graphdb-upload|relation-inference)/)
  })

  it('projects only existing functional Markdown paths and warns when a model snapshot leads the graph', async () => {
    const context = await service.resolveAutoContext(fixture.root, fixture.signal)
    expect(context).toMatchObject({
      chunksStatus: 'ready', featureCount: 2, sourceDoc: 'requirements.pdf', mineruMd: 'mineru.md',
      features: [{ label: '在线音乐', markdown: feature, directory: '3.1在线音乐' }],
    })
    const snapshot = await fixture.versions.createSnapshot(fixture.projectId, 'ttl-generated', { kind: 'project' }, fixture.signal)
    await fixture.projects.recordGraphdbSync(fixture.projectId, {
      ...repo, recordSchemaVersion: 1, syncedAt: new Date(0).toISOString(), snapshotId: snapshot.snapshotId,
      ttlSha256: '0'.repeat(64), ttlPath: 'output/project.ttl',
    }, fixture.signal)
    const stale = await service.compilePreview({ workspaceRoot: fixture.root, templateId: 'model-relations-query', slots: {} }, fixture.signal)
    expect(stale.warnings).toEqual(['graphdb-stale'])
    await writeFile(join(fixture.root, 'chunks.json'), JSON.stringify({ chunks: [{
      chunk_type: 'functional_requirement', title: '在线音乐', requirement_path: [{ section_id: '3.1', name: '在线音乐' }],
    }] }))
    await expect(service.resolveAutoContext(fixture.root, fixture.signal)).resolves.toMatchObject({
      chunksStatus: 'ready', features: [{ markdown: feature }],
    })
    await writeFile(join(fixture.root, 'chunks.json'), '{')
    await expect(service.resolveAutoContext(fixture.root, fixture.signal)).resolves.toMatchObject({ chunksStatus: 'invalid', features: [] })
  })

  it('stages a streamed source without replacing active files and rejects fabricated slots', async () => {
    const bytes = new TextEncoder().encode('# New source')
    const body = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(bytes); controller.close() } })
    const upload = await service.uploadInput({
      filename: 'mineru.md', workspaceRoot: fixture.root, sessionId: 'root', templateId: 'model-itemize', slotKey: 'mineruMd',
    }, body, fixture.signal)
    expect(upload.path).toMatch(/^\.modeling\/staging\/template-inputs\/input-/)
    expect(await readFile(join(fixture.root, upload.path), 'utf8')).toBe('# New source')
    expect(await readFile(join(fixture.root, 'mineru.md'), 'utf8')).toBe('# Legacy original')
    const draft = { templateId: 'model-itemize', workspaceRoot: fixture.root, slots: { mineruMd: upload.path } }
    const compiled = await service.compilePreview(draft, fixture.signal)
    expect(compiled.prompt).toContain(JSON.stringify(join(fixture.root, upload.path)))
    await expect(service.compilePreview({ ...draft, slots: { mineruMd: '../outside.md' } }, fixture.signal)).rejects.toMatchObject({
      code: MODELING_ERROR_CODES.INVALID_INPUT,
    })
    await expect(service.compilePreview({ ...draft, slots: { immutableGuardrails: [] } }, fixture.signal)).rejects.toMatchObject({
      code: MODELING_ERROR_CODES.INVALID_INPUT,
    })
  })

  it('accepts a TTL file across the upload boundary for the authorized upload scenario', async () => {
    const payload = templateInputUploadQuerySchema.parse({
      filename: 'browser.TTL', workspaceRoot: fixture.root, sessionId: 'root', templateId: 'model-graphdb-upload', slotKey: 'ttlPath',
    })
    const input = new TextEncoder().encode('<urn:a> <urn:b> <urn:c> .')
    const body = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(input); controller.close() } })
    const staged = await service.uploadInput(payload, body, fixture.signal)
    expect(staged.format).toBe('ttl')
    expect(await readFile(join(fixture.root, staged.path))).toEqual(Buffer.from(input))
  })

  it('publishes workflow-derived prompts without replacing scenario or native command identities', async () => {
    const derived = promptTemplateSpecSchema.parse({
      recordSchemaVersion: 1, templateId: 'example-template', slashName: 'model-example', label: 'Example workflow',
      aliases: [], autoContextBindings: ['workspace-root'], userSlots: [], immutableGuardrails: ['保留原文'],
      expectedArtifacts: ['report.json'], promptBodyTemplate: '生成工作流报告。', source: 'workflow', targetKind: 'workflow', targetId: 'example',
    })
    await service.publishWorkflowTemplate(derived)
    expect(service.list().at(-1)).toEqual(derived)
    const result = await service.compilePreview({ workspaceRoot: fixture.root, templateId: derived.templateId, slots: {} }, fixture.signal)
    expect(result.prompt).toContain('modeling_run_workflow')
    expect(result.prompt).toContain('"workflowId": "example"')
    await expect(service.publishWorkflowTemplate({ ...derived, slashName: 'plan' })).rejects.toMatchObject({ code: MODELING_ERROR_CODES.CONFLICT })
    await expect(service.publishWorkflowTemplate({ ...derived, templateId: 'model-feature' })).rejects.toMatchObject({
      code: MODELING_ERROR_CODES.CONFLICT,
    })
  })
})
