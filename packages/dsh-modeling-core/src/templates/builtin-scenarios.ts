/** Read-only scenario content aligned with the three modeling pipelines in the user manual. */
import { promptTemplateSpecSchema } from '@modeling/dsh-modeling-protocol'
import type { PromptTemplateSpec } from '@modeling/dsh-modeling-protocol'

type Slot = PromptTemplateSpec['userSlots'][number]
type SkillScenario = Extract<PromptTemplateSpec, { targetKind: 'skill' }>

const documents = ['docx', 'pdf'] as const
const markdown = ['md'] as const
const itemization = ['workspace-root', 'source-doc', 'mineru-md'] as const
const featureContext = ['workspace-root', 'chunks-json', 'relations-json'] as const
const graphContext = ['workspace-root', 'graphdb-config'] as const
const graphDestination = [
  { key: 'repoUrl', label: 'GraphDB 地址', type: 'text', required: true },
  { key: 'repoId', label: '仓库 ID', type: 'text', required: true },
  { key: 'explicitAuth', label: '显式授权', type: 'auth-confirm', required: true },
] as const
const featureDirectory: Slot = { key: 'featureDir', label: '功能目录', type: 'feature-select', required: true }

/** Corresponding original document and Markdown inputs for first-time itemization. */
export const itemizationInputSlots: readonly Slot[] = [
  { key: 'sourceDoc', label: '原始需求文档', type: 'file-select', fileFormats: documents, required: true },
  { key: 'mineruMd', label: 'MinerU Markdown', type: 'file-select', fileFormats: markdown, required: true },
]

function builtin(spec: Omit<SkillScenario, 'recordSchemaVersion' | 'templateId' | 'source' | 'targetKind' | 'targetId'> & {
  readonly targetId: string
}): PromptTemplateSpec {
  return promptTemplateSpecSchema.parse({
    ...spec, recordSchemaVersion: 1, templateId: spec.slashName, source: 'builtin', targetKind: 'skill',
  })
}

/** The ten builtin entries, in the user manual's scenario order. */
export const builtinScenarios: readonly PromptTemplateSpec[] = Object.freeze([
  builtin({
    slashName: 'model-itemize', label: '首次文档条目化', aliases: ['条目化', '拆分', 'itemize', 'scenario1'],
    targetId: 'requirement-itemizer', autoContextBindings: itemization,
    userSlots: itemizationInputSlots,
    promptBodyTemplate: '按系统功能将需求文档拆分为独立 Markdown，逐项检查主要功能、章节和概述是否遗漏。',
    immutableGuardrails: [
      '保留功能概述和系统概述，不修改原始文档或 MinerU Markdown。',
      '仅从功能概述、功能列表或正文的明确描述提取有原文证据的项目级 includes；不得根据目录层级推断包含关系。',
      '列出概述与详细章节的不一致项。',
    ],
    expectedArtifacts: ['chunks.json', '根级功能概述与系统概述 Markdown', '每个功能的独立 Markdown', 'project_relation_seed', 'requirement_relations.json', '条目化校验与不一致项报告'],
  }),
  builtin({
    slashName: 'model-itemize-diff', label: '版本升级差异条目化', aliases: ['版本升级', '差异', 'itemization diff', 'scenario2'],
    targetId: 'requirement-itemizer', autoContextBindings: [...featureContext, 'source-doc', 'mineru-md'],
    userSlots: [
      { key: 'newSourceDoc', label: '新版原始需求文档', type: 'file-select', fileFormats: documents, required: true },
      { key: 'newMineruMd', label: '新版 MinerU Markdown', type: 'file-select', fileFormats: markdown, required: true },
    ],
    promptBodyTemplate: '重新条目化新版需求，并与当前项目的 chunks.json、关系种子和不一致项逐项比较。',
    immutableGuardrails: [
      '新版条目化先在独立临时区进行；不得覆盖旧版本产物，不得仅靠移动旧目录代替重新条目化。',
      '先输出新增、删除、改名、变更和需要重新建模的功能差异报告，再决定重跑范围。',
      '复核 includes 及其原文证据，不得根据目录层级推断包含关系。',
    ],
    expectedArtifacts: ['新版 chunks.json 与功能条目候选', '增删改及重建范围差异报告', 'includes 关系证据复核', '旧版与新版不一致项对比'],
  }),
  builtin({
    slashName: 'model-feature', label: '单功能完整建模', aliases: ['单功能建模', 'dsl', 'feature modeling', 'scenario3'],
    targetId: 'requirement-analysis-pipeline', autoContextBindings: featureContext,
    userSlots: [{ key: 'featureMdPaths', label: '功能条目', type: 'multi-feature', required: true }],
    promptBodyTemplate: '为所选功能生成原子需求、实体、条件逻辑、四类 DSL、对齐结果及测试用例。选择多个条目时逐项处理和报告，合并各自的关系增量。',
    immutableGuardrails: [
      '从本功能原文增量维护项目关系，保留原文证据和跨功能约束；不得修改原始需求 Markdown。',
      '仅将原文唯一确定且可验证的内容写回 DSL。',
      'DSL 语法检查、统一校验或对齐失败时阻断测试用例生成并报告原因；每项可测试需求须有实际断言和 DSL/原文追溯。',
    ],
    expectedArtifacts: [
      'requirements.json、实体表、if-then、relation_delta.json 和合并后的 requirement_relations.json',
      'Environment.dsl、ExternalScenarios/*.dsl、Statecharts/*.dsl、DialogMaps/*.dsl',
      'requirement_dsl_map.json、alignment_result.json、alignment_report.md、completion_plan.md、alignment_changes.md',
      'testcase/测试用例.xlsx、testcase/requirement_testcase_map.json',
    ],
  }),
  builtin({
    slashName: 'model-check-relations', label: '核查遗漏跨功能关系', aliases: ['跨功能关系', 'relation', 'scenario4'],
    targetId: 'requirement-context-parse', autoContextBindings: featureContext,
    userSlots: [{ key: 'featureMdPath', label: '功能条目', type: 'feature-select', required: true }],
    promptBodyTemplate: '回到所选功能原文核对优先级、互斥、禁止切换和包含关系，将可确认关系写入条目关系增量并供项目级合并。',
    immutableGuardrails: [
      '关系须附原文证据；有歧义的项目关系交由人工确认。',
      '不得根据同名信号、目录关系或领域常识新增依赖。',
    ],
    expectedArtifacts: ['原文证据、relation_delta.json、待人工确认的项目关系'],
  }),
  builtin({
    slashName: 'model-dsl-align', label: 'DSL 对齐与语法复验', aliases: ['对齐', '语法修复', 'align', 'scenario5'],
    targetId: 'requirement-dsl-alignment', autoContextBindings: featureContext,
    userSlots: [featureDirectory, { key: 'focusIssues', label: '重点问题', type: 'text', required: false }],
    promptBodyTemplate: '读取 requirements.json、requirement_dsl_map.json 和全部 DSL 路径。复验 ExternalScenario 条件表达式、状态机重复、DialogMap 页面、控件与跳转等问题。',
    immutableGuardrails: [
      '变量显示名与 DSL 规范标识符分离；表达式应使用语法允许的标识或引用形式。',
      '不得删除业务条件换取语法通过。仅修复原文唯一确定且可验证的内容，其余写入 completion_plan.md。',
    ],
    expectedArtifacts: ['alignment_result.json、修改的 DSL 文件、修改依据、语法复验结果、completion_plan.md 中的未解决项'],
  }),
  builtin({
    slashName: 'model-gen-testcase', label: '重新生成测试用例', aliases: ['测试用例', 'testcase', 'scenario6'],
    targetId: 'requirement-to-testcase', autoContextBindings: featureContext,
    userSlots: [featureDirectory],
    promptBodyTemplate: '读取 requirements.json、alignment_result.json、requirement_dsl_map.json 和 alignment_report.md，刷新可追溯的测试用例。',
    immutableGuardrails: [
      '只基于通过语法、统一校验和对齐硬门禁的 DSL 生成；每个可测试 requirement_id 必须有实际断言。',
      '前置校验失败、存在 partial/missing 或存在未覆盖断言时停止，列出阻塞项，不生成正式用例。',
    ],
    expectedArtifacts: ['testcase/测试用例.xlsx', 'testcase/requirement_testcase_map.json'],
  }),
  builtin({
    slashName: 'model-dsl-to-ttl', label: '本地 TTL 转换与校验', aliases: ['ttl', '本体转换', 'scenario7'],
    targetId: 'dsl-to-ttl', autoContextBindings: ['workspace-root', 'relations-json'],
    userSlots: [{ key: 'outputTtlPath', label: '输出 TTL 路径', type: 'text', required: false, placeholder: 'output/project.ttl' }],
    promptBodyTemplate: '将项目已验证的 DSL 和 requirement_relations.json 转换为本地 ABox TTL。',
    immutableGuardrails: ['仅做本地 Turtle 校验，不连接、不上传、不修改 GraphDB。'],
    expectedArtifacts: ['ABox TTL 路径、实体和关系统计、本地校验结果及问题列表'],
  }),
  builtin({
    slashName: 'model-graphdb-upload', label: '授权上传至 GraphDB', aliases: ['授权上传图谱', '上传图谱', 'upload', 'scenario8'],
    targetId: 'graphdb-upload', autoContextBindings: graphContext,
    userSlots: [{ key: 'ttlPath', label: '已验证的 ABox TTL', type: 'file-select', fileFormats: ['ttl'], required: true }, ...graphDestination],
    promptBodyTemplate: '核对已验证的 ABox TTL、GraphDB 地址与仓库 ID；在完成根会话授权后，仅追加所选 ABox。',
    immutableGuardrails: [
      '仅追加该 ABox；严禁清库、严禁覆盖 TBox/SHACL、严禁执行推理。',
      '不得将本消息作为写入凭证；若执行层授权未就绪，仅提供待上传清单或生成本地 TTL。',
    ],
    expectedArtifacts: ['上传状态、三元组数量、中文标签抽样、SHACL 验证结果'],
    requiresExplicitAuth: { resourceKind: 'graphdb', operations: ['append-abox'], forbiddenByDefault: ['clear-repo', 'overwrite-schema', 'run-inference'] },
  }),
  builtin({
    slashName: 'model-ontology-infer', label: '授权执行本体关系推理', aliases: ['授权本体关系推理', '关系推理', '冲突分析', 'infer', 'scenario9'],
    targetId: 'relation-inference', autoContextBindings: graphContext,
    userSlots: graphDestination,
    promptBodyTemplate: '确认指定仓库的 ABox、TBox 和 SHACL 已准备完成，再经根会话授权推理数据依赖、潜在写冲突和状态机问题。',
    immutableGuardrails: [
      '每条推理关系必须包含 relationSource、relationTarget、isInferred=true、subtype 和 evidence。',
      '不得凭同名信号、共享连接或目录层级单独判定为依赖。',
      '授权仅限指定仓库的推理，不追加 ABox、不清库、不覆盖 TBox/SHACL。',
    ],
    expectedArtifacts: ['数据依赖、写冲突、状态机问题及其关系证据'],
    requiresExplicitAuth: { resourceKind: 'graphdb', operations: ['run-inference'], forbiddenByDefault: ['append-abox', 'clear-repo', 'overwrite-schema'] },
  }),
  builtin({
    slashName: 'model-relations-query', label: '只读查询与导出图谱关系', aliases: ['查询关系', 'query', 'scenario10'],
    targetId: 'relations-query', autoContextBindings: graphContext,
    userSlots: [
      { key: 'featureName', label: '功能名', type: 'text', required: false },
      { key: 'repoUrl', label: 'GraphDB 地址', type: 'text', required: false },
      { key: 'repoId', label: '仓库 ID', type: 'text', required: false },
    ],
    promptBodyTemplate: '查询指定仓库中与所选功能有关的已有关系；未限定功能时查询项目已有关系。',
    immutableGuardrails: ['纯只读，不上传、不推理、不修改仓库。'],
    expectedArtifacts: ['JSON 关系类型、起点、终点、证据、置信度与统计'],
  }),
])
