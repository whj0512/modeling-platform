/** Legacy name mappings and default artifact contracts for the sixteen modeling Skills. */
import { skillNameSchema, UNFILED_SKILL_FOLDER_ID } from '@modeling/dsh-modeling-protocol'
import type { SkillFolderRecord, SkillIoContract, SkillMetaRecord } from '@modeling/dsh-modeling-protocol'

type SecurityLevel = SkillMetaRecord['securityLevel']

const folders = [
  ['itemization', null, '文档条目化'],
  ['feature-modeling', null, '单功能建模'],
  ['context-parsing', 'feature-modeling', '上下文解析'],
  ['dsl-generation', 'feature-modeling', 'DSL生成'],
  ['alignment-testing', 'feature-modeling', '对齐与测试'],
  ['ontology', null, '本体关系管理'],
  ['compatibility', null, '统筹模板（兼容）'],
  [UNFILED_SKILL_FOLDER_ID, null, '未分类'],
] as const

/** Stable logical folder ids and their default hierarchy. */
export const defaultSkillFolders: readonly SkillFolderRecord[] = folders.map(
  ([folderId, parentId, name], order) => ({ recordSchemaVersion: 1, folderId, parentId, name, order }),
)

/** Displays an undeclared contract without inferring artifacts from arbitrary instructions. */
export const emptySkillContract: SkillIoContract = { inputs: [], outputs: [], params: {} }

const context = ['requirements.json', 'entity_registry.json', 'if-then.md'] as const
const dsl = ['Environment.dsl', 'ExternalScenarios/*.dsl', 'Statecharts/*.dsl', 'DialogMaps/*.dsl'] as const
const aligned = ['alignment_result.json', 'alignment_grammar_validation.json', 'requirement_dsl_map.json'] as const

function builtin(
  legacyId: string, name: string, folderId: string,
  inputs: readonly string[], outputs: readonly string[], params: SkillIoContract['params'],
  securityLevel: SecurityLevel = 'workspace-write',
) {
  return { legacyId, skillName: skillNameSchema.parse(name), folderId, ioContract: { inputs, outputs, params }, securityLevel }
}

/** Built-in defaults keyed by the canonical native name. */
export const builtinSkillContracts = new Map([
  builtin('requirement_chunk_segment', 'requirement-chunk-segment', 'itemization',
    ['source-markdown'], ['chunks.json'], { source: 'path' }),
  builtin('requirement_chunk_extract', 'requirement-chunk-extract', 'itemization',
    ['source-markdown', 'chunks.json'], ['chunk-markdown'], { projectRoot: 'path' }),
  builtin('requirement_itemizer', 'requirement-itemizer', 'itemization',
    ['source-markdown'], ['chunks.json', 'chunk-markdown'], { projectRoot: 'path' }),
  builtin('requirement_context_parse', 'requirement-context-parse', 'context-parsing',
    ['chunk-markdown'], [...context, 'relation_delta.json'], { featureDir: 'path' }),
  builtin('requirement_environment', 'requirement-environment', 'dsl-generation',
    [context[0], context[1]], [dsl[0]], { featureDir: 'path' }),
  builtin('requirement_externalScenario', 'requirement-externalscenario', 'dsl-generation',
    [...context, dsl[0]], [dsl[1]], { featureDir: 'path' }),
  builtin('requirement_constraint', 'requirement-constraint', 'dsl-generation',
    context, [dsl[2]], { featureDir: 'path' }),
  builtin('requirement_dialogMap', 'requirement-dialogmap', 'dsl-generation',
    context, [dsl[3]], { featureDir: 'path' }),
  builtin('requirement_dsl_alignment', 'requirement-dsl-alignment', 'alignment-testing',
    [...context, ...dsl], aligned, { featureDir: 'path' }),
  builtin('requirement_to_testcase', 'requirement-to-testcase', 'alignment-testing',
    [context[0], ...aligned, ...dsl], ['test-cases', 'testcase/selfcheck_report.json', 'testcase/requirement_testcase_map.json'],
    { featureDir: 'path' }),
  builtin('dsl_to_ttl', 'dsl-to-ttl', 'ontology',
    [...dsl, 'relation_delta.json'], ['abox-ttl'], { projectRoot: 'path' }),
  builtin('graphdb_upload', 'graphdb-upload', 'ontology',
    ['abox-ttl'], ['graphdb-facts'], { repoId: 'string' }, 'privileged-auth'),
  builtin('relation_inference', 'relation-inference', 'ontology',
    ['graphdb-facts'], ['graphdb-inferred-relations'], { repoId: 'string' }, 'privileged-auth'),
  builtin('relations_query', 'relations-query', 'ontology',
    ['graphdb-facts', 'graphdb-inferred-relations'], ['relations-json', 'relations-ttl'], { repoId: 'string' }, 'read-only'),
  builtin('requirement_analysis_pipeline', 'requirement-analysis-pipeline', 'compatibility',
    ['chunk-markdown'], [...context, ...dsl, ...aligned, 'test-cases'], { featureDir: 'path' }),
  builtin('requirement_to_ontology', 'requirement-to-ontology', 'compatibility',
    ['source-markdown'], ['abox-ttl', 'graphdb-facts', 'graphdb-inferred-relations'], { projectRoot: 'path' }, 'privileged-auth'),
].map(contract => [contract.skillName, contract]))

/** Legacy identifiers requiring exact matching before generic kebab-case normalization. */
export const legacySkillNames = new Map([...builtinSkillContracts.values()].map(({ legacyId, skillName }) => [legacyId, skillName]))
