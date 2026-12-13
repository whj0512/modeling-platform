# AGENTS.md

`modeling-platform` 是面向 **DeepSeek Harness**（Web Client 与 Electron Desktop）构建的**智能建模平台 Cordis 插件组合包**。所有在此仓库工作的 Coding Agent 在修改或新增任何代码前，必须严格阅读并遵守本文件的架构红线、编码风格、冲突裁决与分阶段验收流程。

> **用词规范**：**MUST** 表示必须遵守，**MUST NOT** 表示禁止，**SHOULD** 表示强烈建议。  
> **规则优先级**：**本 `AGENTS.md`（12 条 INV 红线 + 冲突统一裁决 + 编码风格） > 执行蓝图与 `phases/` > 方案 1 > 方案 0**。若任何文档中的类型签名细节与 `E:/deepseek-harness` 提交 `22ddee3792` 源码存在细微差异，以**本地基座源码实际类型**为真源并在阶段汇报中说明，但 MUST NOT 借此绕过下方任何架构红线。

---

## 1. 权威参考资料（开工前必读）

- **DeepSeek Harness 本地基座源码**：`E:/deepseek-harness`（`master`，提交 `22ddee3792402c3e70ec5f86a63c3e3e895a2f60`，版本 `0.2.1-rc.3`；编译与 lint 基线对照其 `tsconfig.base.json`、`.oxlintrc.json`、`.editorconfig`）
- **总架构与分阶段蓝图**：`G:/BaiduSyncdisk/学习/基于Deepseek-Harness的智能建模平台/架构设计与分阶段实施计划_Agent执行蓝图.md`
- **分阶段详细执行规格（按序执行）**：
  - `Phase 0`：`G:/BaiduSyncdisk/学习/基于Deepseek-Harness的智能建模平台/phases/Phase0_脚手架与最小插件接线.md`
  - `Phase 1`：`G:/BaiduSyncdisk/学习/基于Deepseek-Harness的智能建模平台/phases/Phase1_项目工作空间与零Git版本引擎.md`
  - `Phase 2`：`G:/BaiduSyncdisk/学习/基于Deepseek-Harness的智能建模平台/phases/Phase2_原生Skill对接与资产管理树.md`
  - `Phase 3`：`G:/BaiduSyncdisk/学习/基于Deepseek-Harness的智能建模平台/phases/Phase3_场景提示词模板与手动斜杠触发.md`
  - `Phase 4`：`G:/BaiduSyncdisk/学习/基于Deepseek-Harness的智能建模平台/phases/Phase4_工作流引擎与HITL对话协作卡片.md`
  - `Phase 5`：`G:/BaiduSyncdisk/学习/基于Deepseek-Harness的智能建模平台/phases/Phase5_工作流可视化编排画布与嵌套再编排.md`
  - `Phase 6（总纲）`：`G:/BaiduSyncdisk/学习/基于Deepseek-Harness的智能建模平台/phases/Phase6_产物可视化工作台与双端终验.md`
    - `Phase 6A`：`G:/BaiduSyncdisk/学习/基于Deepseek-Harness的智能建模平台/phases/Phase6A_Node端DSL双向转换与本体图谱服务端.md`
    - `Phase 6B`：`G:/BaiduSyncdisk/学习/基于Deepseek-Harness的智能建模平台/phases/Phase6B_DSL与Flow双视图双向编辑器.md`
    - `Phase 6C`：`G:/BaiduSyncdisk/学习/基于Deepseek-Harness的智能建模平台/phases/Phase6C_AntV_G6_GraphDB关系展示图谱.md`
    - `Phase 6D`：`G:/BaiduSyncdisk/学习/基于Deepseek-Harness的智能建模平台/phases/Phase6D_JSON语义视图_RTM与Diff工作台_拓展与双端终验.md`
- **技术方案与插槽参考**：
  - `G:/BaiduSyncdisk/学习/基于Deepseek-Harness的智能建模平台/方案1_DeepSeek-Harness实现方案.md`
  - `G:/BaiduSyncdisk/学习/基于Deepseek-Harness的智能建模平台/DeepSeek Harness 架构与界面插槽.md`
- **功能基线与建模领域素材**：`G:/BaiduSyncdisk/学习/基于Deepseek-Harness的智能建模平台/方案0.md`、`架构设计文档.pdf`、`使用手册.pdf`、`部署指南.pdf`

---

## 2. 跨文档冲突统一裁决（唯一真源）

为消除历史方案（`方案 1`）与执行蓝图之间的全部口径差异，以下 **10 项裁决** 为全仓唯一标准，Agent MUST 严格照此实现：

| # | 冲突 / 待决项 | 最终统一标准（唯一真源） | 废弃写法（MUST NOT 使用） |
| :--- | :--- | :--- | :--- |
| 1 | **工作流对话卡片机制** | 使用标准 `modeling_run_workflow` 工具调用 + `tool.call.toolview`（`key: 'modeling_run_workflow'`）+ `modeling_workflow_runs` 存储域 + `dsh-resource://modeling/workflow-run/<runId>` 资源流 | 禁止自定义 Session 事件 `modeling-workflow/*`、禁止 `conversation.chat.node` 工作流事件定义、禁止 `appendPluginRecord()` |
| 2 | **Host-Client 传输层** | 统一通过 `ModelingHostTransport` / `ModelingClientTransport` 抽象；独立仓一元 RPC 按端点通过 `ctx.connection.fetch.register({ path: '/api/<endpoint>', methods: ['POST'], requestBody: 'buffered', ... })` 承载标准 `ClientRequest`/`ServerResponse` 信封（客户端保持调用 `ctx.connection.rpc.call('/api', endpoint, payload, signal)`），SSE 与流式上传同走 `ctx.connection.fetch` 精确路由；Typert `@Remote` + `ctx.remote.$mount` 仅作为后续合入 Harness 仓内时的可选底层实现 | 禁止调用 `ctx.connection.rpc.intercept('/api', ...)`（已被 `TypertGateway` 独占）；禁止 `ctx.connection.rpc.handle('/modeling', ...)`（强耦 `webServer` 且绕过 `/api` waterfall）；禁止 UI/资源层耦合具体传输或直接调用 `fetch()` |
| 3 | **模板编译发送 RPC** | 统一命名为 `modeling.templates.compileAndPreparePrompt` | 废弃 `compileAndDispatch` |
| 4 | **可视化注册匹配字段** | 统一命名为 `match`（`(filePath: string, parsedContent?: unknown) => boolean`） | 废弃 `schemaMatcher` |
| 5 | **`ModelingVisualizerSpec` 归属包** | 归属 `@modeling/dsh-modeling-visualizers`（`src/client/registry.ts`）；`dsh-modeling-protocol` 严禁引用 `React.ComponentType` 等任何 React/DOM 类型 | 禁止在 `dsh-modeling-protocol` 中定义含 React 组件类型的接口 |
| 6 | **状态与字面量联合成员** | 全部字面量联合成员统一使用 **kebab-case**；工作流挂起状态统一为 `'awaiting-hitl'` | 废弃 `'awaiting_hitl'` 等 snake_case 状态字面量 |
| 7 | **Skill 运行时标识名** | 代码、工作流定义、测试断言与 `$DSH_HOME/skills/` 目录名一律使用规范 **kebab-case**（与磁盘预置一致，如 `requirement-dsl-alignment`、`requirement-externalscenario`、`requirement-dialogmap`、`graphdb-upload`、`relation-inference`）；旧版下划线/驼峰名仅允许出现在 `legacyId` 字段中 | 禁止在运行时引用或目录名中使用 `requirement_dsl_alignment`、`graphdb_upload` 等旧名，亦禁止将磁盘真实名误写为 `requirement-external-scenario` / `requirement-dialog-map` |
| 8 | **错误码常量与 Wire 值** | 在 `dsh-modeling-protocol` 的 `MODELING_ERROR_CODES` 表中以 `UPPER_SNAKE` 常量键枚举，其 wire 值统一遵循 Harness `RemoteError` 规范采用 `modeling/<kebab-case>`（如 `MODELING_ERROR_CODES.ORIGINAL_BASELINE_IMMUTABLE = 'modeling/original-baseline-immutable'`、`MODELING_ERROR_CODES.SKILL_IN_USE = 'modeling/skill-in-use'`） | 禁止散落裸字符串错误码或混用无前缀 wire 码 |
| 9 | **注释语言与异步清理** | 标识符、错误码、日志键名与 JSDoc 标签使用英文；注释正文可使用简洁中文或英文，同一文件内 MUST 保持统一。严禁裸写 `void reconcile()`，非 `await` 的 Promise MUST 写成 `void p.catch(reportError)` | 禁止裸 `void fn()` 吞异常、禁止混杂中英文风格 |
| 10 | **`storageDomain` 域名与表名** | 直接采用符合 Harness `UNIT_NAME_RE = /^[a-z][a-z0-9_]*$/` 的小写 `snake_case`：`modeling_skills`（`folders`、`skill_meta`）、`modeling_workflows`（`workflows`、`versions`）、`modeling_workflow_runs`（`runs`）、`modeling_templates`（`templates`）、`modeling_projects`（`projects`）、`modeling_audit`（`records`）；不做“逻辑名/物理名双套映射”；记录内部 JSON 字段维持 camelCase | 废弃 `modeling-*` 连字符域名与 `skillMeta` 驼峰表名；禁止加逻辑/物理双名映射层 |

---

## 3. 不可违反的架构红线（12 条 Hard Invariants）

### 基座与插件边界
- **INV-01（零核心侵入）**：MUST NOT 修改 `E:/deepseek-harness` 下的任何源码；全部能力通过本仓库的 Cordis Bundle 插件安装交付，同时兼容 `web` 与 Electron `desktop` Profile。
- **INV-02（Session 日志合规）**：MUST NOT 调用 `appendPluginRecord()` 或追加未在 `SessionEventMap` 声明的自定义事件。对话内可回放的双视角工作流卡片 MUST 锚定于 `modeling_run_workflow`（`tool.call.toolview`）+ `modeling_workflow_runs` 存储 + `dsh-resource://modeling/workflow-run/<runId>` 实时流（历史记录缺失时降级展示冻结 `tool/result` JSON）。
- **INV-03（实时推送合规）**：MUST NOT 向 `ctx.remote.$on` 动态扩展业务事件（`dsh-api-remotes` 转发白名单编译期固化）。所有 Host→Client 实时推送 MUST 走流式 RPC / SSE 与 `ctx.resources`。
- **INV-12（Slot 与生命周期洁净）**：仅允许使用本地 `22ddee3792` 已验证的 Slot key，MUST NOT 使用本地缺失的官网 Slot（`hoc`、`conversation.chat.markdown.fence`、`conversation.chat.user.before`、`conversation.hero.frame`、`useContextMenu`）。所有注册 MUST 包裹在 `ctx.effect()` 内，确保停用与 HMR 重载无残留监听器与样式。

### Skill 资产管理边界
- **INV-04（原生 `$DSH_HOME/skills` 与只读无版本治理）**：
  - 物理 Skill 包直接落盘 `$DSH_HOME/skills/<kebab-name>/`，100% 复用原生 `dsh-skill-filesystem` 扫描与 `ctx.skills` 调用，MUST NOT 编写自定义 `SkillProvider`；
  - 逻辑目录树、I/O 契约与资产关系由 Host `ctx.storageDomain`（`modeling_skills`）维护，监听原生 `skills/change` 自动对账；
  - 导入旧版下划线/驼峰 Skill 时自动规范化为合规 kebab-case（`/^[a-z0-9]+(?:-[a-z0-9]+)*$/`）并保留 `legacyId`；
  - MUST NOT 做 Skill 版本管理（不留旧版物理备份目录，同名导入经确认直接覆盖）；
  - MUST NOT 实现 Skill 在线创建与在线编辑（仅提供树形组织、ZIP 导入注册、只读详情/代码预览、安全删除与归档）；
  - MUST NOT 在 `$DSH_HOME/skills/` 内建嵌套目录或无关隐藏目录（源码仅跳过 `.system`）。
- **INV-05（单一入口）**：Skill 资产管理仅保留左栏 `sidebar.panellist`（`id: 'modeling.skills'`）+ 主区 `main`（`key: 'modeling.skills'`）单一入口，MUST NOT 注册右栏伴随 Skill Tab。

### 对话、提示词模板与 HITL 边界
- **INV-06（手动 `/` 模板触发）**：场景提示词模板仅允许用户手动键入 `/` 通过 `ctx.inputTriggers.registerSource` 调出并在 `conversation.input.dock` 填充槽位发送；MUST NOT 实现自然语言自动意图劫持（不注册 `ctx.systemPrompt` 路由指引或 `modeling_propose_scenario` Tool），MUST NOT 在 `conversation.input.left` 添加额外模板按钮，暂不实现“实时中断/插话纠偏/定向对话”。
- **INV-07（Root Session HITL 与显式授权）**：存活子 Agent MUST NOT 调用 `ctx.userQuestions.ask()` 或申请权限升权。所有人工确认与 GraphDB 高危授权（上传/清库/覆盖 Schema/推理）MUST 在 Host `ModelingWorkflowEngine` 持久化挂起检查点（`status: 'awaiting-hitl'`），路由至 **Root Session** 的 `conversation.composer`（`chain/session`）完成，批准后落盘 `modeling_audit` 并签发内存一次性作用域 Token；下游高危工具 MUST fail-closed 核验 Token。

### 工作流编排与质量门禁边界
- **INV-08（并发背压池）**：`dsh-subagent` 的 `maxActiveSubagents` 默认为 `8` 且超限直接以 `ACTIVATION_LIMIT_REACHED` 拒绝而不排队。`ForEach` 批处理 MUST 内置工作流级 FIFO 并发信号量池（默认上限 3，动态感知剩余配额）与单条目失败隔离/断点重试。
- **INV-09（门禁两层分工）**：MUST NOT 在平台引擎重写 DSL 语法解析（Grammar Checker）、对齐算法或 Turtle/SHACL 校验脚本。领域校验全部由 Skill 内部已有脚本完成并产出结构化 JSON / 退出码；平台 `gate` 节点仅做确定性文件读取与安全无 `eval` 布尔表达式路由。工作流编排仅做可视化画布，MUST NOT 实现对话驱动编排、上下文亲和组或推荐大模型画像。

### 可视化与项目版本管理边界
- **INV-10（主区建模工作台、DSL 只读可视化与 GraphDB G6 图谱规范）**：从左栏工作区处（`sidebar.panellist` `id: 'modeling.workbench'` + `sidebar.workspaces.session.row.action`/`menu.item`）打开覆盖主内容页的当前工作区**建模工作台**（`main` `key: 'modeling.workbench'`），集中聚合工作区各功能目录下的 **`requirements.json`** 与 **`requirement_dsl_map.json`** 展示全部需求及其关联 DSL 制品，并在工作台内直接切换查看从 GraphDB 查询的 AntV G6 5.x 可拖拽关系展示图谱；四类 DSL（工作台内嵌及右侧文档栏 `@modeling/preview-dsl` 共用组件）提供 **CodeMirror 6 文本编辑 + 历史 Diff + 只读可视化模型查看**（`@antv/x6@3.x` + `@antv/x6-react-shape@3.x` 完全复用参考仓 `components/nodes` 四维度节点与样式，严守 React 18 锁定且零 `antd`，无画布编辑与 Flow→DSL 逆向写回）；不编写专门的单文件 `*.json`、`*.ttl`、`*.xlsx` 预览组件（均直接复用基座原生处理，且 TTL 生成阶段不展示关系图谱）；仅在 ABox TTL 成功上传至 GraphDB 后，**仅由主区建模工作台「GraphDB 关系图谱」Tab（唯一入口，不注册右栏 `@modeling/tab-graph`，不在右侧文件树提供关系图入口）**严格按本工作区最近已同步仓库（`syncRecord.repoUrl` / `repoId`，方案 A）经 Node.js 只读 GraphDB SPARQL 查询并渲染 AntV G6 5.x 关系图谱（原文事实 `origin = explicit` MUST 画实线、推理结论 `origin = inferred` MUST 画虚线）；所有 Node.js DSL→RBG 解析、工作台聚合与只读 GraphDB 查询均集成在 `dsh-modeling-core`（不依赖外部 Python FastAPI，亦不得替代 `INV-09` 的 Skill 严格门禁）。
- **INV-11（零 Git 版本管理与原文硬保护）**：
  - 项目版本管理 MUST NOT 引入 Git 库或调用 `git` 子进程；统一使用 `<project_root>/.modeling/`（`baselines/`、`objects/<sha256>` 内容寻址去重池、`snapshots/<snapshotId>.json`、`staging/`）配合 `@deepseek-ai/dsh-atomic-write`（`writeFileAtomic`）实现自动快照、跨快照 Diff 与安全回滚；
  - 工作区根目录 MUST 始终保持与既有 16 项建模 Skill 100% 兼容的平铺结构；
  - MUST 在 Host 注册 `ctx.tools.guard()` 单调同步守卫，硬性拦截任何对只读原文基线（原始 DOCX/PDF、MinerU MD、已锁定条目 MD）及 `.modeling/**` 的写操作。

---

## 4. 仓库结构与包边界约束

```text
modeling-platform/
├── AGENTS.md                             # 本文件
├── .editorconfig / .oxlintrc.json        # 格式与静态检查配置
├── package.json / pnpm-workspace.yaml    # pnpm workspace (Node >= 24.9, TypeScript ESM)
├── tsconfig.base.json / vitest.config.ts
├── scripts/
│   ├── build-client-bundle.mjs           # 客户端 lazy-CJS 打包脚本（window.__ModuleLoader__.load）
│   └── verify-invariants.ts              # 红线静态扫描脚本
├── examples/dsh-modeling-sample-ext/     # Phase 6 第三方热插拔扩展示例插件
└── packages/
    ├── dsh-modeling-protocol/            # 共享纯类型、Zod Schema、URI 编解码、错误码表、kebab-case 规范化
    ├── dsh-modeling-core/                # Host 插件：6 个 storageDomain、服务、工作流引擎、Tools、Guard、RPC/SSE/Upload
    ├── dsh-modeling-ui/                  # Client 主插件：传输客户端、toolview 卡片、/模板与 Dock、HITL、Skill树、编排画布、设置
    ├── dsh-modeling-visualizers/         # Client 可视化插件：ctx.modelingVisualizers、documentPreviews、modeling:// 资源与右栏 Tab
    └── dsh-modeling-bundle/              # 发行组合包（cordis.patch.yml 仅指向 core/ui/visualizers 包根名）
```

### 包边界铁律
1. **单向无环依赖**：`core → protocol`、`ui → protocol`、`visualizers → protocol + ui`、`bundle → core + ui + visualizers`。MUST NOT 反向依赖或形成循环（SHOULD 用 lint 规则或依赖检查脚本强制）。
2. **`dsh-modeling-protocol` 纯净性**：MUST NOT 引入任何 `node:*`、DOM 或 React 运行时/类型依赖，保证 Host 与浏览器 Bundle 均可安全内联。
3. **`dsh-modeling-core` Host 隔离**：MUST NOT 导入 `react` 或任何 DOM API。
4. **Client 打包协议**：`dsh-modeling-ui` 与 `dsh-modeling-visualizers` 均导出 `"."`（空 Host half：`export function apply() {}`）与 `"./client"`（`window.__ModuleLoader__.load({ id, factory(require) { ... } })`）。`react`、`react-dom`、`react/jsx-runtime`、`@deepseek-ai/cordis` 及 `dsh.client.inject` 声明的 Harness UI 包 MUST 保持 external；`@xyflow/react` 等自有第三方前端库打入客户端 bundle。
5. **Bundle 根入口规则**：`dsh-modeling-bundle/cordis.patch.yml` 中的 `name` MUST 只写包根名称（如 `@modeling/dsh-modeling-ui`），MUST NOT 写 `./client` 子路径。
6. **传输层与随机 ID 约束**：组件与 `resource-provider` 只能调用 `ModelingClientTransport`，MUST NOT 直接调用 `fetch()`。客户端生成 ID MUST 使用 `@deepseek-ai/dsh-util-crypto`，MUST NOT 使用 `crypto.randomUUID`（非安全上下文不可用，Harness lint 已禁止）。

---

## 5. 编码风格、命名与类型契约规范

### 5.1 运行时、依赖版本与编译格式基线
| 项 | 约束 |
| :--- | :--- |
| 运行时与包管理 | TypeScript ESM（`"type": "module"`），**Node.js `>=24.9.0`**（写入根 `engines.node`），pnpm workspace（`>=10`）。MUST NOT 使用 CJS（`require`/`module.exports`）；唯一例外是构建脚本生成的 lazy-CJS client 产物。 |
| **React 版本锁定** | **MUST 锁定 React 18**（`react`/`react-dom`: `^18.2.0`，对应宿主实装 `18.3.1`；`@types/react`: `~18.3.1`；`@types/react-dom`: `~18.3.0`；`jsx: "react-jsx"`）。**MUST NOT 安装 React 19** 或引入不兼容 React 18 的第三方 UI 库（含 `@xyflow/react` 选型），因为客户端 bundle 将 `react`/`react-dom`/`react/jsx-runtime` 声明为 external 并复用宿主运行期实例。 |
| **核心工具链版本** | `zod`: `^4.4.3`（**MUST 使用 Zod v4**，与 `dsh-storage-domain` 一致，MUST NOT 混装 v3）；`typescript`: `^6.0.3`；`vitest`: `^4.1.11`；`@testing-library/react`: `^16.3.3`；`oxlint`: `1.81.0`；Desktop 宿主对应 Electron `44.7.0`。 |
| `tsconfig` 严格度 | MUST 与 Harness `tsconfig.base.json` / `tsconfig.base.client.json` 对齐：`strict`、`noUncheckedIndexedAccess`、`exactOptionalPropertyTypes`、`noImplicitOverride`、`noFallthroughCasesInSwitch`、`noUnusedLocals`、`noUnusedParameters`、`allowImportingTsExtensions` + `rewriteRelativeImportExtensions`，`target: es2024`（客户端补充 `jsx: "react-jsx"` 与 `lib: ["ES2024", "DOM", "DOM.Iterable", "ESNext.Disposable"]`）。MUST NOT 为通过检查而关闭任何一项。 |
| 导入 | 包内相对导入 MUST 写 `.ts`/`.tsx` 扩展名；跨包导入 MUST 用包名（`@modeling/dsh-modeling-protocol`）。纯类型导入 MUST 写 `import type`；仅引入声明合并时写 `import type {} from '...'` 并在上一行注释说明用途。 |
| 格式 | 2 空格缩进、单引号、**不写分号**、LF 换行、文件以恰好一个换行符结尾。根目录 MUST 提供 `.editorconfig`。 |
| 导出与声明 | 只用具名导出，MUST NOT 使用 `export default`（React 组件同样具名导出）。`const` 优先，禁止 `var`；禁止 `namespace`（Cordis `Config` 惯用写法除外）。 |

### 5.2 统一命名规范
| 对象 | 规则 | 示例 |
| :--- | :--- | :--- |
| 包名 | `@modeling/dsh-modeling-<role>` | `@modeling/dsh-modeling-core` |
| 普通 `.ts` 文件 | kebab-case | `workspace-guard.ts`、`gate-evaluator.ts` |
| React 组件文件 | PascalCase `.tsx`，文件名与主组件同名，单文件单主组件 | `ScenarioSlotBar.tsx` |
| Host 服务类 | `Modeling<Domain>Service` / `Engine` / `Guard` / `Store` | `ModelingWorkflowEngine`、`ProjectVersionStore` |
| Cordis 扩展服务 | `ctx.modeling<Plural>`，camelCase | `ctx.modelingVisualizers`、`ctx.modelingDomainPacks` |
| 模型 Tool 名 | `modeling_<snake_case>` | `modeling_run_workflow`、`modeling_graphdb_upload` |
| RPC 端点 | `modeling.<domain>.<camelMethod>` | `modeling.workflows.resolveHitl` |
| HTTP 路由 | `/api/modeling/{stream\|upload}/<kebab>` | `/api/modeling/upload/skill-zip` |
| storageDomain | `modeling_<snake>`；表名 `snake_case`（MUST 匹配 Harness `UNIT_NAME_RE = /^[a-z][a-z0-9_]*$/`） | `modeling_workflow_runs` / `skill_meta` |
| 记录字段 | camelCase；每条持久化记录 MUST 带 `recordSchemaVersion: 1` | `parentToolCallId` |
| Slot `id`/`key`（list/main） | `modeling.<kebab>` | `modeling.skills`、`modeling.scenario-slot-bar` |
| 文档预览 / 右栏 Tab | `@modeling/preview-<kebab>`、`@modeling/tab-<kebab>`（**定型后不得更改**） | `@modeling/preview-dsl`、`@modeling/tab-diff`、`@modeling/tab-workflow-run` |
| 资源 URI | `dsh-resource://modeling/<kind>/...`（**定型后保持稳定**） | `dsh-resource://modeling/workflow-run/<runId>` |
| 错误码 | 常量键 `UPPER_SNAKE`，wire 值 `modeling/<kebab-case>`，集中于 `MODELING_ERROR_CODES` | `ORIGINAL_BASELINE_IMMUTABLE` → `'modeling/original-baseline-immutable'` |
| 物理 Skill 名 | MUST 匹配 `/^[a-z0-9]+(?:-[a-z0-9]+)*$/`，旧名仅存 `legacyId` | `requirement-externalscenario` |
| 字面量联合成员 | 统一 kebab-case | `'manual-rollback'`、`'awaiting-hitl'` |
| `ctx.effect` 标签 | `'<area>: <what>'` | `'modeling-skills: native catalog sync'` |
| 有意未使用变量 | 加 `_` 前缀 | `_signal` |

### 5.3 类型与契约规则
1. **契约优先**：跨包或跨进程类型 MUST 先在 `dsh-modeling-protocol` 定义并通过 `typecheck` 后再写实现。
2. **单一事实来源**：凡经由 RPC、SSE、上传、磁盘或 `storageDomain` 的数据结构，MUST 先写 Zod Schema 再以 `z.infer` 导出类型，MUST NOT 另手写重复 interface。
3. **不可变**：契约字段 MUST 为 `readonly`，数组用 `readonly T[]`，映射用 `Readonly<Record<…>>`。
4. **判别联合**：节点类型、Gate 规则、快照 `scope`、HITL `kind` 等 MUST 用标签字段（`kind`）区分并以 `switch` 分发；封闭联合的 `default` 分支 MUST 调用 `assertNever`。
5. **品牌化 ID**：`RunId`、`WorkflowId`、`ProjectId`、`SnapshotId`、`AuditId`、`SkillName`、`BaselineId` MUST 使用 branded type，MUST NOT 以裸 `string` 跨边界传递。
6. **禁止类型逃逸**：MUST NOT 使用 `any`（极特殊情况仅允许单行 `// oxlint-disable-next-line` 并写明理由）、`as unknown as`、`@ts-ignore`；`@ts-expect-error` MUST 附 ≥ 10 字理由。
7. **可选字段**：在 `exactOptionalPropertyTypes` 下，可选属性 MUST NOT 显式赋 `undefined`，缺省时直接省略该键。

### 5.4 Cordis 插件与生命周期规则
1. **所有注册均为副作用**：Slot、Tab、DocumentPreview、Resource、Tool、Guard、事件监听、StorageDomain、Fetch 路由（含一元 RPC / SSE / 上传）、`<style>` 注入，MUST 全部写在 `ctx.effect(() => dispose, '<area>: <what>')` 中并返回准确注销函数。
2. **存储句柄所有权**：打开 `storageDomain` 后 MUST 在同一 effect 清理函数调用 `domain.close()`；每个领域仅允许唯一 Host 进程持有写句柄。
3. **扩展服务声明**：`ctx.modelingWorkflows`、`ctx.modelingVisualizers`、`ctx.modelingDomainPacks` MUST 通过 `declare module '@deepseek-ai/cordis'` 合并进 `Context` 并附 JSDoc；`register()` MUST 返回幂等注销函数。
4. **显式注入**：MUST 声明 `inject`，MUST NOT 运行时临时探测必需服务是否存在。
5. **可调参数配置化**：ForEach 并发上限（默认 3）、Loop `maxRetries`、默认 GraphDB 地址与仓库、快照保留策略等 MUST 声明为经校验的插件 `Config` 字段（可在 `cordis.patch.yml` 或设置页调整）；协议常量与安全不变量（kebab 正则、受保护路径）保持固定。
6. **waterfall 与早失败**：waterfall 监听器 MUST 正确调用 `next()`；引用缺失的 Skill、子工作流或门禁评估器时，MUST 在加载或 Dry-Run 阶段直接报错，MUST NOT 静默跳过。
7. **仅限四大拓展维度**：Skill 资产包、工作流评估器/模板（`ctx.modelingWorkflows`）、产物可视化渲染器（`ctx.modelingVisualizers`）、领域规则包（`ctx.modelingDomainPacks`）。MUST NOT 过度设计多大模型能力路由池或外部工程连接器抽象。

---

## 6. Host 侧、异步错误处理与 Client/React 约束

### 6.1 Host 侧编码底线
| 场景 | 约束 |
| :--- | :--- |
| 写磁盘 | 所有替换式写入 MUST 使用 `@deepseek-ai/dsh-atomic-write` 的 `writeFileAtomic`；MUST NOT 直接 `fs.writeFile` 覆盖产物、快照清单或 Skill 文件。 |
| 路径比较 | 守卫与回滚路径 MUST 先 `realpath` 再规范化（处理 Windows 大小写、8.3 短名、`..`、符号链接）；`.modeling/**` 始终受保护。 |
| ZIP 导入 | 逐条目检查：拒绝绝对路径、`..`、符号链接；先解压至临时目录完成全部校验后再落盘 `$DSH_HOME/skills/`。 |
| Gate 表达式 | MUST 用纯递归下降 AST 求值器；MUST NOT 使用 `eval`、`new Function`、`vm` 或向 `setTimeout` 传字符串。 |
| Guard 回调 | `ctx.tools.guard()` 回调 MUST 为同步、无副作用纯判断（读内存路径集合快照），拒绝时返回结构化错误码。 |
| 高危操作 | GraphDB Tool MUST 先核验一次性 Token（`runId + repoId + operationScope`，用后核销），失败即 fail-closed 拒绝且零 HTTP 请求发出。 |
| 版本管理 | MUST NOT 引入 Git 相关库（如 `simple-git`、`isomorphic-git`、`nodegit`）或调用 `git` 子进程。 |
| 子 Agent | 子级路径 MUST NOT 调用 `ctx.userQuestions.ask()` 或申请升权；ForEach MUST 先从 FIFO 信号量池获名额再 `startActivation`。 |
| 领域校验 | MUST NOT 在平台代码重写 DSL 语法检查、对齐算法或 Turtle/SHACL 校验；只读 Skill 输出 JSON 与退出码。 |

### 6.2 异步与错误处理
1. **Promise 不得悬空**：每个 Promise 要么 `await`，要么以 `void p.catch(reportError)` 显式处理错误，MUST NOT 裸写 `void fn()`。
2. **取消传播**：长耗时 API（RPC handler、SSE、子级派发、对象池扫描）MUST 接收并向下透传 `AbortSignal`，中止后立即关闭流与清理资源。
3. **类型化失败**：业务错误 MUST 使用 `MODELING_ERROR_CODES` 与结构化 `details`（如 `SKILL_IN_USE` 附受影响工作流列表），MUST NOT 仅抛裸字符串。
4. **资源流错误帧**：`ctx.resources` 异步生成器遇到错误 MUST `yield { ok: false, error }`，MUST NOT 抛出未捕获异常。
5. **边界校验原则**：RPC 入参、SSE 帧、上传载荷、磁盘 JSON、`storageDomain` 记录、模型 Tool 参数 MUST 用 Zod 校验；同进程已有静态类型保证的内部调用 MUST NOT 重复运行时校验。
6. **空 `catch` 纪律**：确需忽略异常时 MUST 命名错误变量并注释原因，且对应 `try` 块仅包含一条语句。
7. **不确定状态显式暴露**：写盘或授权中途失败时 MUST 停止后续节点并将运行置为可见 `failed`/`blocked`，MUST NOT 自动降级继续执行。

### 6.3 Client / React 约束
1. **文案全部本地化**：UI 文本 MUST 通过 `ctx.locale` / `t()` 提供，MUST NOT 硬编码；英文文案采用 sentence case。
2. **样式隔离**：CSS 通过 `<style data-plugin="<pkgName>">` 注入，停用即移除；class 统一加 `modeling-` 前缀，SHOULD 优先复用 Harness CSS 变量，避免写死颜色值。
3. **会话级状态隔离**：按 Session 隔离的状态（`activeTemplateDraft`、`pendingHitl`、`selectionBridge`）MUST 存于 `store/session-ui.ts`，MUST NOT 放全局可变单例。
4. **函数组件规范**：只使用函数组件与 Hooks；props 类型命名为 `<Component>Props` 且字段均为 `readonly`。
5. **严格入口与可视化红线**：不注册 Skill 右栏 Tab；不注册右栏 `@modeling/tab-graph` 且不在右侧文件树提供 GraphDB 关系图入口（仅从主区建模工作台打开）；不在 `conversation.input.left` 加按钮；不注册 `ctx.systemPrompt` 路由或 `modeling_propose_scenario`；图谱中 `is_inferred=false` 实线、`is_inferred=true` 虚线不可被渲染逻辑改写。

---

## 7. 注释、测试风格与自动化检查落地

### 7.1 注释与文档
1. 每个模块文件开头 MUST 有一段 JSDoc，说明职责与对外承诺行为。
2. 每个导出项 MUST 有 JSDoc；函数类导出 MUST 写 `@param`，非 void 返回值写 `@returns`；Cordis 事件写 `@mode` 与载荷 `@param`。
3. 注释聚焦不变量、失败语义、所有权与时序；MUST NOT 复述代码，MUST NOT 写入修改历史（如“原来是…现在改为…”）。
4. `TODO` / `FIXME` / `XXX` 必须附带责任人或 Issue 编号。

### 7.2 测试风格
1. 使用 Vitest；测试位于各包 `tests/` 目录，命名为 `*.spec.ts`（客户端测试用 `*.client.spec.ts`）。
2. 红线回归用例 MUST 以编号开头命名（如 `describe('REG-01 baseline guard', …)`），便于追溯。
3. 测试必须完全确定性：使用临时目录、假时钟、注入的假 `subagents` / HTTP 客户端；MUST NOT 访问真实 GraphDB 或外网，MUST NOT 依赖 `sleep`。
4. MUST NOT 提交 `.skip` 或 `.only`，MUST NOT 削弱断言；断言应验证可观察副作用（如磁盘 SHA-256 不变、子级启动次数为 0）。
5. 所有注册生命周期资源的模块 MUST 覆盖「启用 → 停用后零残留监听器与 `<style>` 标签」测试。

### 7.3 自动化工具落地（Phase 0 起配置并随 CI/提交强制运行）
| 检查项 | 落地配置 |
| :--- | :--- |
| 编译严格度 | 复用 `E:/deepseek-harness/tsconfig.base.json` 的 `compilerOptions`（不含 `paths`） |
| Lint（oxlint） | 复用 Harness `.oxlintrc.json` 规则集，必开 `no-explicit-any`、`no-floating-promises`、`no-misused-promises`、`no-implied-eval`、`no-unsafe-*`、`ban-ts-comment`、`prefer-const`、`no-restricted-properties(crypto.randomUUID)` |
| 包边界禁令 | `no-restricted-imports`：`protocol` 禁 `node:*`/`react`；`core` 禁 `react`/DOM；全仓禁 `simple-git`/`isomorphic-git`/`nodegit`；`ui`/`visualizers` 组件目录通过 `no-restricted-globals` 禁直接调用 `fetch` |
| 格式与空白 | `.editorconfig` + 提交前空白/换行检查 |
| 红线扫描脚本 | `scripts/verify-invariants.ts`：扫描禁止调用（`appendPluginRecord`、`rpc.intercept(`、`$on(`、`eval(`、`new Function`、禁用 Slot key、未包在 `ctx.effect` 中的 `.register(` 等） |

---

## 8. Agent 分阶段执行 SOP、命令与红线回归矩阵

### 8.1 单阶段 6 步闭环（禁止跳步）
严格按 `Phase 0 → Phase 1 → Phase 2 / Phase 3 → Phase 4 → Phase 5 / Phase 6` 推进，每阶段必须走完：
1. **读文档与源码**：先通读对应 `phases/PhaseN_*.md` 及其中列出的 `E:/deepseek-harness` 参考文件；
2. **先定契约**：在 `dsh-modeling-protocol` 完成 Zod Schema 与类型导出并通过 `typecheck`；
3. **Host + 单测先行**：实现 `dsh-modeling-core` 服务并跑绿对应 Vitest 单测；
4. **Client + 生命周期测**：实现 `dsh-modeling-ui` / `dsh-modeling-visualizers` 并验证停用清理；
5. **构建、静态扫描与安装核对**：执行 `typecheck`、`lint`、`verify-invariants`、`build`、`test`，安装至测试 Profile 并核对 `--dump-config`；
6. **逐项过门禁**：对照对应 Phase 文档的 `Exit Gate` 全部实测通过后再推进下一阶段。

### 8.2 标准校验命令
```powershell
pnpm -r typecheck
pnpm run lint
pnpm run verify-invariants
pnpm -r build
pnpm -r test

# 安装与核对 Harness Profile 生效插件树（web / desktop）
dsh plugin --profile web add ./packages/dsh-modeling-bundle
dsh --profile web --dump-config
```

### 8.3 8 条必须持续守住的核心红线回归测试
| 编号 | 归属阶段 | 必须通过的确定性断言 |
| :--- | :--- | :--- |
| **REG-01** | Phase 1 | 下游写工具修改已锁定原文 `.md` 或 `.modeling/**` 时被 `ctx.tools.guard()` 同步拒绝，返回 `MODELING_ERROR_CODES.ORIGINAL_BASELINE_IMMUTABLE`（`'modeling/original-baseline-immutable'`），磁盘 SHA-256 不变 |
| **REG-02** | Phase 4 | `alignment_result.json` 存在 `missing > 0` 或 `partial > 0` 时 Gate 确定性阻断，`requirement-to-testcase` 启动次数为 0 |
| **REG-03** | Phase 4 | 未经 Root Session 显式授权直接触发 `graphdb-upload` 或 `relation-inference` 时 fail-closed 拒绝，零外部 HTTP 请求 |
| **REG-04** | Phase 4 | `'awaiting-hitl'` 挂起期间重启 Host 后自动恢复授权卡片，批准后从检查点续跑并落盘 `modeling_audit` |
| **REG-05** | Phase 4 | `ForEach` 并行 10 项功能时严格受信号量池控并发，零 `ACTIVATION_LIMIT_REACHED`，单点失败可独立重试 |
| **REG-06** | Phase 2 | 导入下划线/驼峰旧版 Skill ZIP（如 `requirement_externalScenario.zip`）优先按 `builtin-contracts` `legacyId` 映射落盘 `$DSH_HOME/skills/requirement-externalscenario/`（未知旧包回落通用 `normalizeToKebabName`），原生 `ctx.skills.list()` 可见 |
| **REG-07** | Phase 6 | 本地模型/TTL 产生新快照未上传 GraphDB 时，图谱视图与查询/推理模板准确提示版本漂移 |
| **REG-08** | Phase 1 | 单功能版本回滚先自动生成 `manual-rollback` 保护快照，经 `writeFileAtomic` 仅恢复目标功能且不污染原文基线 |

### 8.4 汇报与诚实纪律
- 仅报告实际运行并通过的命令与测试结果；MUST NOT 编造未执行的验证结论。
- MUST NOT 通过 `.skip`、注释断言或放宽 `tsconfig` / lint 规则来“凑绿”。
- 遇到无法从源码自行确定的业务歧义或外部依赖阻塞（如既有四类 DSL 渲染组件的物理包位置与导出接口），先停止臆测并向用户明确提出定位请求。
