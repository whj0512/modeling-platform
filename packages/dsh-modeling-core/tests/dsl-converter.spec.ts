/** Covers visual conversion, exact diagnostics and protected save semantics. */
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { dslToGraphResponseSchema, MODELING_ERROR_CODES } from '@modeling/dsh-modeling-protocol'
import { describe, expect, it } from 'vitest'
import { dslToGraphJson } from '../src/dsl-converter/index.ts'
import { projectDsl, saveDsl } from '../src/transport/dsl-routes.ts'
import { projectFixture } from './project-fixture.ts'

const environment = 'Environment { Human 驾驶员; Machine 系统; Connect from 驾驶员 to 系统 { Interaction 选择模式 { Event 模式按钮 }; }; }'
const scenario = 'Scenario 模式 { if (状态 in [1, 2]) { Interaction 选择模式; } else { while (重试) { { Interaction 选择模式; } || {} } } }'
const statechart = `Statechart 模式 {
  Start 初始;
  State 当前 {
    entry_actions: [{pre_think: 0, post_think: 1, express: "状态=1", type: "action"}]
    during_actions: [{pre_think: 1 post_think: 2 express: "状态=2" type: "action"}]
  };
  Condition 已选择 { condition: "状态>0" yes: 转移 };
  Transition 转移 { loop 2 condition: "满足" from: 已选择 to: 当前 };
  Transition 检查 { from: 初始 to: 已选择 };
}`
const dialog = `DialogMap 界面 {
  Entry 首页;
  Page 模式选择 {
    widgets: [{widget_id:"W1" type:"button" name:"模式" action:"选择" action_type:"navigate" target:null
      display_variants: [{variant_id:"V1" display_text:"确认" condition:"已选择"}]}]
  };
  Transition 打开 { trigger:"启动" trigger_type:"auto" from:首页 to:模式选择 data_carried:["状态"] };
}`

describe('Phase 6A DSL read models', () => {
  it('projects all four dimensions with reference layout and semantic data', () => {
    const ibd = dslToGraphResponseSchema.parse(dslToGraphJson('IBD', '\uFEFF' + environment))
    expect(ibd.graphJson).toMatchObject({
      graph_type: 'IBD', components: [{ id: '驾驶员', render_config: { x: 80 } }, { id: '系统', render_config: { x: 320 } }],
      connectors: [{ interactions: [{ message: '模式按钮', type: 'event' }] }],
    })
    expect(dslToGraphResponseSchema.parse(dslToGraphJson('ESD', scenario, environment)).graphJson).toMatchObject({
      name: '模式', interactions: [
        { sender: { id: '驾驶员' }, message: { message: '模式按钮' }, source: { y: 180 } }, { source: { y: 260 } },
      ],
      interactionRelations: [{ type: 'par' }, { type: 'loop' }, { type: 'alt' }],
    })
    expect(dslToGraphResponseSchema.parse(dslToGraphJson('SC', statechart)).graphJson).toMatchObject({
      nodes: [
        { y: 80 }, { y: 440, entry_action_list: [{ post_think_time: 1 }], during_action_list: [{ pre_think_time: 1 }] },
        { y: 260, branch_yes: 'transition-转移' },
      ],
      transitions: [{ loop_times: 2, sourcePort: '已选择_bottom_0', targetPort: '当前_top_0' }, { source_node: '初始' }],
    })
    expect(dslToGraphResponseSchema.parse(dslToGraphJson('UI', dialog)).graphJson).toMatchObject({
      nodes: [
        { x: 80, y: 80 }, { x: 440, y: 80, widgets: [{ target: null, display_variants: [{ display_text: '确认' }] }] },
      ],
      transitions: [{ source_node: '首页', target_node: '模式选择', data_carried: ['状态'] }],
    })
  })

  it('returns original text coordinates for missing references and syntax errors', () => {
    expect(() => dslToGraphJson('ESD', 'Scenario 模式 {\r\n  Interaction 错误引用;\r\n}', environment))
      .toThrow(expect.objectContaining({
        code: MODELING_ERROR_CODES.INVALID_INPUT,
        details: { line: 2, column: 15, message: 'Interaction 错误引用 is not defined in Environment.dsl' },
      }))
    expect(() => dslToGraphJson('UI', 'DialogMap A {\n  Entry Home;\n  Entry Home;\n}'))
      .toThrow(expect.objectContaining({ details: { line: 3, column: 3, message: 'Expected Page or Transition' } }))
    expect(() => dslToGraphJson('IBD', 'Environment {\n /* unclosed'))
      .toThrow(expect.objectContaining({ details: { line: 2, column: 2, message: 'Unterminated block comment' } }))
    expect(() => dslToGraphJson('UI', dialog.replace('to:模式选择', 'to:不存在')))
      .toThrow(expect.objectContaining({ code: MODELING_ERROR_CODES.INVALID_INPUT }))
  })

  it('uses the Environment in the selected scenario feature and rejects missing context', async () => {
    const { projects, root, projectId, signal, cleanup } = await projectFixture()
    try {
      await mkdir(join(root, '功能', 'ExternalScenarios'), { recursive: true })
      await writeFile(join(root, '功能', 'Environment.dsl'), environment)
      const input = { dimension: 'ESD' as const, dslText: scenario, projectId, filePath: '功能/ExternalScenarios/模式.dsl' }
      expect(await projectDsl(projects, input, signal)).toMatchObject({ environmentPath: '功能/Environment.dsl', dimension: 'ESD' })
      await expect(projectDsl(projects, { ...input, filePath: 'other/ExternalScenarios/模式.dsl' }, signal))
        .rejects.toMatchObject({ code: MODELING_ERROR_CODES.ENVIRONMENT_DSL_REQUIRED })
    } finally {
      await cleanup()
    }
  })
})

describe('REG-01 DSL save protection', () => {
  it('never changes protected bytes and serializes two editors using the same hash', async () => {
    const { projects, root, projectId, signal, cleanup } = await projectFixture()
    try {
      await mkdir(join(root, '.modeling'))
      await writeFile(join(root, '.modeling', 'history.dsl'), 'history')
      await writeFile(join(root, 'locked.dsl'), 'evidence')
      await writeFile(join(root, 'open.dsl'), 'old text')
      await projects.save({ ...projects.get(projectId), readonlyBaselinePaths: ['locked.dsl'] })
      for (const relPath of ['locked.dsl', '.modeling/history.dsl']) {
        await expect(saveDsl(projects, { projectId, relPath, dslText: 'changed' }, signal))
          .rejects.toMatchObject({ code: MODELING_ERROR_CODES.ORIGINAL_BASELINE_IMMUTABLE })
      }
      expect(await readFile(join(root, 'locked.dsl'), 'utf8')).toBe('evidence')
      expect(await readFile(join(root, '.modeling', 'history.dsl'), 'utf8')).toBe('history')
      const expectedSha256 = createHash('sha256').update('old text').digest('hex')
      const first = '\uFEFF// requirement_ids: REQ-1\r\nEnvironment {}\r\n'
      const edit = { projectId, relPath: 'open.dsl', expectedSha256 }
      const [a, b] = await Promise.allSettled([
        saveDsl(projects, { ...edit, dslText: first }, signal),
        saveDsl(projects, { ...edit, dslText: 'late edit' }, signal),
      ])
      expect(a).toMatchObject({ status: 'fulfilled', value: { sha256: createHash('sha256').update(first).digest('hex') } })
      expect(b).toMatchObject({ status: 'rejected', reason: { code: MODELING_ERROR_CODES.CONFLICT } })
      expect(await readFile(join(root, 'open.dsl'), 'utf8')).toBe(first)
    } finally {
      await cleanup()
    }
  })
})
