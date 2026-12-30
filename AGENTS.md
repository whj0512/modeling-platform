# modeling-platform 开发指南

本仓交付 DeepSeek Harness 的 Cordis 智能建模插件组合包，兼容 Web 和 Electron Desktop。
先确认任务涉及的红线，再读下表对应实现和测试。只有正反例能验证原约束时，才删除重复说明。

## 开工与验证

- 先看工作区改动，保留用户已有工作。只改本仓，禁止修改 `E:/deepseek-harness` 核心源码。
- Node.js ≥ 24.9，pnpm ≥ 10，使用根 `package.json` 指定的版本和锁文件。安装用 `pnpm install --frozen-lockfile`。
- 基座以本地 `22ddee3792402c3e70ec5f86a63c3e3e895a2f60`（0.2.1-rc.3）实际类型和插槽为准，签名差异须报告。
- 规则优先级为本文红线、裁决与风格 > 执行蓝图及 phases > 方案 1 > 方案 0。旧文档的文件名不能推翻正文裁决。
- 外部资料根为 `G:/BaiduSyncdisk/学习/基于Deepseek-Harness的智能建模平台`，按任务只读查阅，不作为构建或 CI 输入。
- 各阶段先读《架构设计与分阶段实施计划_Agent执行蓝图》、`phases/PhaseN_*.md` 及所列基座源码。
- 需要背景时查《DeepSeek Harness 架构与界面插槽》、方案 1、方案 0，以及架构设计文档、使用手册和部署指南。
- 开发顺序为 0 → 1 → 2 / 3 → 4 → 5 / 6。阶段内先协议及类型检查，再 Host 与单测，最后 Client 与生命周期测试。
- 全量运行 `pnpm check`。它也是 [CI](.github/workflows/check.yml) 的入口，涵盖下列命令。

```sh
pnpm -r typecheck
pnpm lint
pnpm verify-invariants
pnpm -r build
pnpm -r test
```

单包定位用 `pnpm --filter @modeling/dsh-modeling-<role> test`。加载打包产物的测试需先构建依赖及两个 Client。
实机检查和阶段退出条件见文末。未完成的验收须标明，不得用自动化通过代替真实运行。

## 架构红线与检查索引

下表的链接指向可执行检查或对应回归。检查覆盖直接调用、显式依赖和指定场景，仍需审查别名、动态路径及业务语义。

| 编号 | 必须保持的行为 | 检查入口 |
| --- | --- | --- |
| INV-01 | 只交付 Cordis 插件，Bundle 只指向三个包根，不改宿主，双端都须可用。 | [包与编译配置](packages/dsh-modeling-bundle/tests/workspace.spec.ts) |
| INV-02 | 只用 `modeling_run_workflow` 和同名 `tool.call.toolview`，持久化运行并订阅资源，缺失时回放冻结结果。禁止自定义 Session 事件。 | [卡片与回放](packages/dsh-modeling-ui/tests/workflow.client.spec.ts) |
| INV-03 | 实时数据走流式 RPC、SSE 与 `ctx.resources`，不向远端事件白名单动态注册。 | [Host 路由](packages/dsh-modeling-core/tests/transport.spec.ts) · [Client 流](packages/dsh-modeling-ui/tests/client-transport.client.spec.ts) |
| INV-04 | 原生扫描 `$DSH_HOME/skills/<kebab-name>/`，仅元数据维护逻辑树。只读预览、确认覆盖、归档和安全删除，无自定义 Provider、版本、嵌套包或在线编辑。 | [目录对账](packages/dsh-modeling-core/tests/skill-catalog.spec.ts) · [导入](packages/dsh-modeling-core/tests/skill-importer.spec.ts) |
| INV-05 | Skill 仅由左栏和主区 `modeling.skills` 打开，无右栏 Tab。 | [入口与停用](packages/dsh-modeling-ui/tests/bundle.client.spec.ts) |
| INV-06 | 用户手动输入 `/` 后由 `inputTriggers` 和输入 Dock 填槽。禁止自动意图路由、额外模板按钮、实时插话及定向对话。 | [手动触发](packages/dsh-modeling-ui/tests/trigger-source.client.spec.ts) · [模板](packages/dsh-modeling-core/tests/template-service.spec.ts) |
| INV-07 | 子 Agent 不提问、不升权。上传、清库、覆盖 Schema、推理等须由 Host 挂起，在 Root Session composer 显式批准，先审计再签发一次性令牌。校验失败零 HTTP。 | [授权与恢复](packages/dsh-modeling-core/tests/workflow-engine.spec.ts) · [检查点](packages/dsh-modeling-protocol/tests/boundaries.spec.ts) |
| INV-08 | ForEach 先取 FIFO 名额再启动。默认并发 3，感知剩余配额，隔离失败、按单项重试。 | [调度](packages/dsh-modeling-core/tests/workflow-engine.spec.ts) · [动态上限](packages/dsh-modeling-core/tests/workbench-settings.spec.ts) |
| INV-09 | Skill 独占 DSL 语法、对齐与 Turtle/SHACL 校验。Gate 只读结果，用安全 AST 和退出码路由。仅画布编排，不做对话编排、亲和组或模型画像。 | [表达式](packages/dsh-modeling-core/tests/gate-evaluator.spec.ts) · [发布](packages/dsh-modeling-core/tests/workflow-publish.spec.ts) |
| INV-10 | 左栏与工作区会话行打开主区 `modeling.workbench`。四类 DSL 文本可编辑，Flow 只读。GraphDB 图谱仅在工作台展示，详见下文。 | [工作台](packages/dsh-modeling-visualizers/tests/modeling-workbench.client.spec.ts) · [只读 Flow](packages/dsh-modeling-visualizers/tests/dsl-flow-readonly.client.spec.ts) |
| INV-11 | 项目版本零 Git。保留平铺目录和 `.modeling/` 内容寻址快照。同步守卫保护原始 DOCX/PDF、MinerU MD、锁定条目与全部内部文件。 | [守卫](packages/dsh-modeling-core/tests/workspace-guard.spec.ts) · [回滚](packages/dsh-modeling-core/tests/version-store.spec.ts) |
| INV-12 | 只用已验证 Slot。注册、监听、样式和存储句柄归属 `ctx.effect`，停用和重载必须释放。 | [检查器](packages/dsh-modeling-bundle/tests/invariants.spec.ts) · [存储](packages/dsh-modeling-core/tests/domains.spec.ts) · [双次挂载](packages/dsh-modeling-ui/tests/bundle.client.spec.ts) |

## 跨文档裁决与契约归属

- 工作流事件、模板触发和挂起以 INV-02、06、07 为准。运行资源固定为 `dsh-resource://modeling/workflow-run/<runId>`。
- 跨端只经 ModelingHostTransport / ModelingClientTransport。Host 用 `connection.fetch.register` 为每个 `/api/<endpoint>` 注册精确 POST、buffered 路由。
- Client 保留 `connection.rpc.call('/api', endpoint, payload, signal)` 和标准信封。SSE、上传走精确 fetch 路由，组件和资源层不可直连。
- 禁止抢占 `/api` 拦截器或另挂 `/modeling`。Typert 仅在未来并入基座时评估。模板发送使用 `modeling.templates.compileAndPreparePrompt`。
- [传输契约](packages/dsh-modeling-protocol/src/transport.ts) 定义端点和路径。[可视化注册表](packages/dsh-modeling-visualizers/src/client/registry.ts) 独占含组件的 `ModelingVisualizerSpec`，匹配字段用 `match`。
- 状态和字面量联合使用 kebab-case，挂起为 `awaiting-hitl`。Skill 物理名称、引用与断言取自 [原生映射](packages/dsh-modeling-core/src/skills/builtin-contracts.ts)。
- 旧 Skill ID 仅用于导入输入及 `legacyId`。先匹配内置映射，再通用规范化。ZIP 逐项验证，在临时目录完成检查后才落盘。
- 错误键用 UPPER_SNAKE，wire 值用 `modeling/<kebab-case>`，仅从 [MODELING_ERROR_CODES](packages/dsh-modeling-protocol/src/common.ts) 引用，附结构化 details。
- 六个存储域与表名由 [domains.ts](packages/dsh-modeling-core/src/storage/domains.ts) 定义，小写 snake_case，无双名映射。单 Host 持有写句柄，同一 effect 关闭。
- 所有持久化记录含 `recordSchemaVersion: 1`，字段 camelCase。边界数据先写 Zod 4 Schema 再推导只读类型，禁止手写重复契约。
- ID 使用 [品牌类型](packages/dsh-modeling-protocol/src/identities.ts) 和 SkillName。判别联合按 kind 穷举，用 assertNever 收尾，省略缺失可选键。
- 注释正文同一文件统一用中文或英文，标识符、错误码、日志键和 JSDoc 标签用英文。异步任务必须 await 或以 `void task.catch(reportError)` 处理。
- 稳定 URI、Slot 与预览 ID 不随重构改名。Tool 用 `modeling_<snake_case>`，RPC 用 `modeling.<domain>.<camelMethod>`，保留 `modeling.ping`。

## 审计后的保留项

- 方案 0 提供业务背景，方案 1 与插槽清单用于溯源。旧方案的右栏图谱、专用 JSON/TTL/XLSX 视图及反向编辑均不再适用。
- 验证 REG-02 时区分汇总计数与实际 WF-2 的 coverage、blocking_requirement_ids。若报告内部矛盾，须确认判定口径后再改生产规则。
- 新建仓库可选的初始 TBox/SHACL 写入经 [管理 RPC](packages/dsh-modeling-core/src/transport/graph-routes.ts)，不在工作流令牌测试覆盖内。是否也要走 Root 授权须单列评审。

## 实现边界

- 依赖方向为 core / ui → protocol，visualizers → ui + protocol，bundle → core + ui + visualizers。禁止反向引用和循环。
- protocol 不依赖 Node、DOM、React，core 不依赖 DOM、React。跨包用包名，包内相对导入带 .ts/.tsx，纯类型用 import type。
- 使用 TypeScript ESM、具名导出和 const，禁用 var、类型逃逸和 namespace（Cordis Config 惯例除外）。空类型导入须说明声明合并用途。
- [构建脚本](scripts/build-client-bundle.mjs) 生成唯一允许的 lazy-CJS 产物。Client 包根提供空 Host，./client 经宿主 `window.__ModuleLoader__.load` 加载。
- 固定 React 18，React、React DOM、JSX runtime、Cordis 和声明注入的宿主 UI 包保持 external。自有前端库随包交付。
- [oxlint](.oxlintrc.json) 和 [AST 规则](scripts/invariant-rules.ts) 分工。新增规则同时添加能命中和不会误报的用例，禁止以跳过、放宽或批量豁免通过。
- 不用 any、经 unknown 双重断言或 @ts-ignore。@ts-expect-error 须附至少 10 字理由。禁止使用 .skip、.only 和未处理的 Promise。
- 遵守 [.editorconfig](.editorconfig)，单引号、无分号。普通文件 kebab-case，主组件与 .tsx 文件同名 PascalCase，仅函数组件、Hooks 和只读 Props。
- 模块和导出写 JSDoc，函数写 @param 和非 void 的 @returns，事件写 @mode。解释所有权和失败语义，待办附责任人或 Issue。
- 服务显式 inject。Cordis 扩展声明合并到 Context，register 返回幂等注销函数。effect 标签用 `area: what`，waterfall 必须调用 next。
- 仅扩展 Skill 包、工作流评估器与模板、可视化渲染器、领域规则包。缺失引用在加载或 Dry-Run 时报错。
- 可调参数进入校验过的 Config，含并发、重试、GraphDB 默认值及快照保留策略。安全约束不可配置为关闭。
- 仅在边界校验 RPC、SSE、上传、磁盘、存储和工具载荷。长操作传递 AbortSignal，资源流以失败帧报告错误。
- 不得吞错。确需忽略时 try 仅含一条语句，命名异常并说明原因。写入或授权不确定时阻断后续执行并显示 failed/blocked。
- 授权令牌绑定 runId、仓库地址、repoId 和操作，用后核销。并发、取消、过期和重启均须保持隔离。
- 路径先 realpath 再规范化，覆盖大小写、短名和符号链接。Guard 只同步读内存快照。替换写用 writeFileAtomic，回滚前建保护快照。
- UI 文案经 locale / t()，英文 sentence case。样式用带 data-plugin 的 style、modeling- 类名前缀和宿主变量。客户端 ID 使用 dsh-util-crypto。
- 会话草稿、挂起和选区状态走 [Session 存储](packages/dsh-modeling-ui/src/client/store/session-ui.ts)，不得跨会话共享可变单例。

## 可视化与验收证据

- 工作台按功能聚合 requirements.json 与 requirement_dsl_map.json。DSL → RBG、工作台聚合和只读查询在 core 内完成，不依赖 Python FastAPI。
- 工作台和右栏 @modeling/preview-dsl 共用 CodeMirror 6、历史 Diff、X6 3.x 与 x6-react-shape 3.x 节点。复用参考节点样式，零 antd，不反写 Flow。
- 普通 JSON、TTL、XLSX 使用原生预览。生成 TTL 不展示关系图。ABox 上传成功后仅按本工作区最近 syncRecord.repoUrl/repoId 查询。
- 禁止右栏图谱 Tab 或文件树图谱入口。G6 5.x 支持拖拽，显式事实实线、推理虚线。[查询条件](packages/dsh-modeling-core/tests/ontology-graph.spec.ts) · [线型](packages/dsh-modeling-visualizers/tests/g6-graph-model.spec.ts)
- Vitest 放各包 tests，使用 *.spec.ts 或 *.client.spec.ts。隔离临时目录、时钟、HTTP 和子 Agent，不依赖 sleep、真实 GraphDB 或外网。
- 红线回归以编号开头。优先断言磁盘、调用次数、请求目的地和资源释放。新增注册必须覆盖启用、停用及重载。

| 阶段 | 核对点与证据 |
| --- | --- |
| 0 | 检查包树、POST 与流取消，核对 [Client 传输](packages/dsh-modeling-ui/tests/client-transport.client.spec.ts)。 |
| 1 | REG-01 原文哈希不变，REG-08 单功能回滚隔离，见 INV-11。 |
| 2 | REG-06 旧包规范化和原生可见性，见 INV-04。使用隔离 Skill 验证覆盖和删除。 |
| 3 | 手动 `/`、草稿隔离、原生命令兼容和授权预览，见 INV-06。 |
| 4 | REG-02 对齐失败零下游启动，REG-03 未授权零请求，REG-04 恢复后批准再续跑，REG-05 FIFO 与单项重试，见 INV-07/08。 |
| 5 | [画布](packages/dsh-modeling-ui/tests/workflow-canvas.client.spec.ts)、嵌套循环拒绝、发布和模板联动。 |
| 6A / 6B | [DSL 解析与保存](packages/dsh-modeling-core/tests/dsl-converter.spec.ts)、四维模型和 [文本编辑](packages/dsh-modeling-visualizers/tests/dsl-dual-editor.client.spec.ts)。 |
| 6C / 6D | REG-07 [同步漂移](packages/dsh-modeling-visualizers/tests/graphdb-relationship-panel.client.spec.ts)、模板警告、引用、Diff、[扩展热卸载](examples/dsh-modeling-sample-ext/tests/extension.spec.ts)。 |

## 人工验收和交付

1. 在隔离 DSH_HOME 用 `dsh plugin --profile web add ./packages/dsh-modeling-bundle` 安装，执行 `dsh --profile web --dump-config`。Desktop 由 Electron 管理，使用其测试 Profile。
2. 核对插件树、启停、样式和导航。按所涉阶段 Exit Gate 验证原生 Skill、工作流、Root 授权、版本恢复、DSL 与图谱。真实高危操作仍须显式授权。
3. 全部阶段门禁有实测证据后再推进。报告实际运行命令、结果、人工缺口与阻塞原因。业务歧义或重大接口变更须单列求证，不凭猜测改行为。
