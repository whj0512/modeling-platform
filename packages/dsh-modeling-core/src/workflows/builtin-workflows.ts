/** Predefined modeling releases composed from the native Skill catalog. */
import { promptTemplateSpecSchema, skillNameSchema, workflowDefinitionSchema, workflowIdSchema } from '@modeling/dsh-modeling-protocol'
import type { GateEvaluationRule, GraphdbOperation, WorkflowDefinition, WorkflowEdge, WorkflowNode } from '@modeling/dsh-modeling-protocol'

import { itemizationInputSlots } from '../templates/builtin-scenarios.ts'
import type { WorkflowTemplateBundle } from './workflow-service.ts'

type Skill = Extract<WorkflowNode, { kind: 'skill' }>
const release = '1.0.0'
const artifactDirectory = ['Environment.dsl', 'ExternalScenarios/*.dsl', 'Statecharts/*.dsl', 'DialogMaps/*.dsl']
const modeled = [...artifactDirectory, 'relation_delta.json']
const alignmentRule: GateEvaluationRule = {
  kind: 'json-expr', artifactRelPath: 'alignment_result.json',
  expr: 'blocking_requirement_ids.length == 0 && coverage.length > 0 && coverage.every(item.status != "missing" && item.status != "partial")',
}
const grammarRule: GateEvaluationRule = {
  kind: 'json-expr', artifactRelPath: 'alignment_grammar_validation.json',
  expr: 'passed == true && strict == true && grammar_runtime_ready == true'
    + ' && grammar_copies_synchronized == true && checker_copy_synchronized == true && upstream_requirements_unchanged == true',
}
const testcaseRule: GateEvaluationRule = {
  kind: 'json-expr', artifactRelPath: 'testcase/selfcheck_report.json',
  expr: 'execution_mode == "formal" && failed.length == 0',
}

function skill(nodeId: string, skillName: string, settings: Pick<Skill, 'snapshotBefore' | 'snapshotAfter' | 'lockItemization'> = {}): Skill {
  return { nodeId, label: skillName, kind: 'skill', skillName: skillNameSchema.parse(skillName), ...settings }
}

function edge(fromNodeId: string, toNodeId: string, condition?: WorkflowEdge['condition']): WorkflowEdge {
  return { fromNodeId, toNodeId, ...(condition === undefined ? {} : { condition }) }
}

function sub(nodeId: string, target: string): WorkflowNode {
  return {
    nodeId, label: target, kind: 'subworkflow',
    reference: { kind: 'pinned', workflowId: workflowIdSchema.parse(target), version: release },
  }
}

function auth(nodeId: string, label: string, operation: GraphdbOperation): WorkflowNode {
  const operations: readonly GraphdbOperation[] = ['append-abox', 'clear-repo', 'overwrite-schema', 'run-inference']
  return {
    nodeId, label, kind: 'hitl', useProjectGraphdb: true, request: {
      kind: 'graphdb-auth', scope: {
        repoUrl: 'http://localhost:7200', repoId: 'requirement',
        allowedOps: [operation], forbiddenOps: operations.filter(other => other !== operation),
      },
    },
  }
}

function workflow(
  workflowId: string, label: string, exposedContract: WorkflowDefinition['exposedContract'],
  nodes: readonly WorkflowNode[], edges: readonly WorkflowEdge[],
): WorkflowTemplateBundle {
  return { definition: workflowDefinitionSchema.parse({
    recordSchemaVersion: 1, workflowId, version: release, label, status: 'published', exposedContract, nodes, edges,
    subWorkflowRefs: nodes.flatMap(node => node.kind === 'subworkflow' ? [node.reference] : []),
  }) }
}

const itemization = workflow('wf-1', '文档条目化', {
  inputs: ['source-markdown'], outputs: ['chunks.json', 'chunk-markdown', 'requirement_relations.json'], params: { source: 'path' },
}, [
  skill('segment', 'requirement-chunk-segment'),
  { nodeId: 'check-chunks', label: '核对条目清单', kind: 'gate', rule: { kind: 'json-expr', artifactRelPath: 'chunks.json', expr: 'chunks.length > 0' } },
  { nodeId: 'confirm-chunks', label: '确认条目划分', kind: 'hitl', request: {
    kind: 'confirm', summary: '请审阅条目清单。确认后提取并锁定功能条目原文。', artifactPath: 'chunks.json',
  } },
  skill('extract', 'requirement-chunk-extract', { lockItemization: true }),
], [
  edge('segment', 'check-chunks'), edge('check-chunks', 'confirm-chunks', 'pass'), edge('confirm-chunks', 'extract', 'approve'),
])

const feature = workflow('wf-2', '单功能 DSL 建模与测试', {
  inputs: ['chunk-markdown'], outputs: [...modeled, 'test-cases'], params: { featureMdPath: 'path' },
}, [
  skill('context', 'requirement-context-parse'),
  skill('environment', 'requirement-environment'), skill('external', 'requirement-externalscenario'),
  skill('constraints', 'requirement-constraint'), skill('dialogs', 'requirement-dialogmap'),
  skill('align', 'requirement-dsl-alignment', { snapshotBefore: 'pre-align', snapshotAfter: 'post-align' }),
  skill('alignment-role', 'requirement-dsl-alignment'),
  { nodeId: 'check-alignment', label: 'DSL 对齐门禁', kind: 'gate', rule: alignmentRule },
  { nodeId: 'repair', label: '修订 DSL 对齐问题', kind: 'loop', bodyNodeId: 'alignment-role', until: alignmentRule },
  { nodeId: 'check-grammar', label: 'DSL 语法门禁', kind: 'gate', rule: grammarRule },
  skill('testcases', 'requirement-to-testcase', { snapshotAfter: 'feature-completed' }),
  { nodeId: 'check-testcases', label: '测试用例自检门禁', kind: 'gate', rule: testcaseRule },
], [
  edge('context', 'environment'), edge('context', 'external'), edge('context', 'constraints'), edge('context', 'dialogs'),
  edge('environment', 'external'),
  ...['environment', 'external', 'constraints', 'dialogs'].map(id => edge(id, 'align')),
  edge('align', 'check-alignment'), edge('check-alignment', 'repair', 'loop'),
  edge('check-alignment', 'check-grammar', 'pass'), edge('repair', 'check-grammar', 'pass'),
  edge('check-grammar', 'testcases', 'pass'), edge('testcases', 'check-testcases'),
])

const ontology = workflow('wf-3', '本体关系管理', {
  inputs: modeled, outputs: ['abox-ttl', 'graphdb-facts', 'graphdb-inferred-relations', 'relations-json', 'relations-ttl'], params: {},
}, [
  skill('ttl', 'dsl-to-ttl', { snapshotAfter: 'ttl-generated' }),
  auth('authorize-upload', '确认仅追加 ABox', 'append-abox'), skill('upload', 'graphdb-upload'),
  auth('authorize-inference', '确认执行关系推理', 'run-inference'), skill('infer', 'relation-inference'),
  skill('query', 'relations-query'),
], [
  edge('ttl', 'authorize-upload'), edge('authorize-upload', 'upload', 'approve'),
  edge('upload', 'authorize-inference'), edge('authorize-inference', 'infer', 'approve'), edge('infer', 'query'),
])

const overview = workflow('wf-e2e', '全景智能建模', {
  inputs: ['source-markdown'], outputs: [...itemization.definition.exposedContract.outputs,
    ...feature.definition.exposedContract.outputs, ...ontology.definition.exposedContract.outputs], params: { source: 'path' },
}, [
  sub('itemization', 'wf-1'),
  { nodeId: 'features', label: '逐功能建模与测试', kind: 'foreach', itemsBinding: 'chunks.json#chunks', bodyNodeId: 'feature', mergeRelationDeltas: true },
  sub('feature', 'wf-2'), sub('ontology', 'wf-3'),
], [edge('itemization', 'features'), edge('features', 'ontology')])

function withItemizationTemplate({ definition }: WorkflowTemplateBundle): WorkflowTemplateBundle {
  return {
    definition,
    template: promptTemplateSpecSchema.parse({
      recordSchemaVersion: 1, source: 'workflow', templateId: definition.workflowId, slashName: definition.workflowId,
      label: definition.label, aliases: [], targetKind: 'workflow', targetId: definition.workflowId,
      autoContextBindings: ['workspace-root', 'source-doc', 'mineru-md'],
      userSlots: itemizationInputSlots,
      immutableGuardrails: [
        '原始文档与 MinerU Markdown 须来自同一版本，审批后按原文基线锁定。',
        '已锁定的原文与平台版本目录保持只读。高危操作需要在根会话中显式授权。',
      ],
      expectedArtifacts: definition.exposedContract.outputs,
      promptBodyTemplate: '运行' + definition.label + '。用原始需求文档做语义划分，用对应的 MinerU Markdown 按片段提取条目。',
    }),
  }
}

function withOntologyTemplate({ definition }: WorkflowTemplateBundle): WorkflowTemplateBundle {
  return {
    definition,
    template: promptTemplateSpecSchema.parse({
      recordSchemaVersion: 1, source: 'workflow', templateId: definition.workflowId, slashName: definition.workflowId,
      label: definition.label, aliases: ['本体', '图谱', 'graphdb', 'ontology'], targetKind: 'workflow', targetId: definition.workflowId,
      autoContextBindings: ['workspace-root', 'graphdb-config'],
      userSlots: [
        { key: 'repoUrl', label: 'GraphDB 地址', type: 'text', required: true },
        { key: 'repoId', label: '仓库 ID', type: 'text', required: true },
      ],
      immutableGuardrails: [
        '已锁定的原文与平台版本目录保持只读。高危操作需要在根会话中显式授权。',
        '上传 ABox 与执行本体推理前，均须在根会话审批面板确认目标 GraphDB 服务地址、仓库与操作范围。',
      ],
      expectedArtifacts: definition.exposedContract.outputs,
      promptBodyTemplate: '运行' + definition.label + '。将项目已验证的 DSL 转换为 ABox TTL，并按根会话显式授权写入指定 GraphDB 仓库、执行推理与只读查询。',
    }),
  }
}

/** Built-in immutable releases in dependency order. */
export const builtinWorkflows: readonly WorkflowTemplateBundle[] = [
  withItemizationTemplate(itemization), feature, withOntologyTemplate(ontology), withItemizationTemplate(overview),
]

/** Operation-scoped WF-3 releases targeted by the existing explicit-authorization templates. */
export const builtinWorkflowVariants: readonly WorkflowDefinition[] = [
  {
    ...workflow('wf-3', '仅追加 ABox', { inputs: ['abox-ttl'], outputs: ['graphdb-facts'], params: { ttlPath: 'path' } }, [
      auth('authorize-upload', '确认仅追加 ABox', 'append-abox'), skill('upload', 'graphdb-upload'),
    ], [edge('authorize-upload', 'upload', 'approve')]).definition,
    version: release + '+append-abox',
  },
  {
    ...workflow('wf-3', '执行关系推理', { inputs: ['graphdb-facts'], outputs: ['graphdb-inferred-relations'], params: {} }, [
      auth('authorize-inference', '确认执行关系推理', 'run-inference'), skill('infer', 'relation-inference'),
    ], [edge('authorize-inference', 'infer', 'approve')]).definition,
    version: release + '+run-inference',
  },
]
