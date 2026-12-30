# 工作区与会话不可用的根因及版本兼容计划

2026-12-29 · 适用于本仓建模插件、开发版 Web 和本机 Electron Desktop

## 结论与当前决策

本次故障的直接原因是 **Web 宿主只能打开 v2 工作区存储，实际读到了 v3**。工作区注册表初始化失败，导致目录选择和会话控制同时失效。不加载建模插件也能复现。当前 Web 已通过独立数据目录恢复，原始 v3 数据保留。

保留 `22ddee3` 作为当前交付基线，Web 启动与导入共用目录锁。另行验证 `0.4.0-rc.1` 的 Web 与 Desktop，双端验收通过后再评审统一基座。即使版本统一，也应保持不同宿主进程各自持有独立的可写数据目录。

## 故障链和证据

| 环节 | 检查结果 |
| --- | --- |
| 数据位置 | 旧基座的 `packages/bundle/base/cordis.patch.yml` 第 141、185 行分别从 `DSH_HOME` 解析 `sessions` 和 `storages`。Web 和 Desktop 使用不同的 Profile 名称仍可能读写同一份 `storages/workspace.json`。 |
| 第一处失败 | `packages/workspace/workspace/src/spec.ts` 第 25、78、83 行要求 v2 和工作区直接持有的 `path`。旧版 `packages/storage/storage-json/src/format.ts` 第 67–70 行拒绝版本不匹配。实测启动日志为 `StorageError: unit 'workspace': stored version 3 != expected 2`。 |
| 服务依赖 | `packages/workspace/workspace/src/index.ts` 第 195–200 行在初始化时打开存储。失败后 `workspaceRegistry` 不可用。`packages/api/session-controller/src/index.ts` 第 135–148 行和 `packages/api/workspace-controller/src/index.ts` 第 56 行都依赖它。 |
| 目录选择 | `WorkspaceController` 的构造函数在第 82 行通过 `ctx.plugin(DirectoryPickerController)` 装载子服务。父服务未激活时，即使 `directoryPicker` 原生后端已经存在，子控制器也不会注册。 |
| 页面报错 | `packages/api/gateway/src/index.ts` 第 818–824 行查不到接收服务，返回 `gateway/service-unavailable`。左栏调用方 `packages/client/ui-workspace/src/client/navigation.ts` 第 406–407 行追加 `directory picker failed`。同时，控制台的 `session/control` 报 `sessionController` 不可用。 |

上表的源码路径均相对于本地 Harness 提交 `22ddee3792402c3e70ec5f86a63c3e3e895a2f60`。插件 [Bundle](../packages/dsh-modeling-bundle/cordis.patch.yml) 启用原生 Skill 扫描并插入三个建模包，未替换上述控制器。行尾快捷按钮从 37 px 收窄至 16 px 解决了另一个点击范围问题，无法解释网关的服务缺失。

### 为什么较新的宿主可以用，旧版重开却失败

本机安装的 `F:/DSH/resources/app.asar` 标识 Desktop 为 `0.4.0-rc.1`。只读核对其中 `dsh/node_modules/@deepseek-ai/` 下的构建产物得到以下结果。

- `dsh-workspace/lib/index.js` 第 559–562、828–840、1485–1503 行声明版本 3、兼容读取版本 2，并在启动时执行 `rewriteDirectoryRecords()`。旧工作区的目录被写入单独的环境记录，工作区改为通过 `defaultEnvironmentId` 引用环境。
- `dsh-api-workspace-controller/lib/index.js` 第 20–29 行仍为客户端提供 `path` 和 `sessionIds`，其中路径来自环境的主目录。这次已确认的是磁盘结构变化。客户端契约需要独立验证，不能仅凭磁盘字段变化重写所有组件。
- 这条升级路径可以解释默认目录中出现的 v3 数据。没有首次改写时的进程或审计记录，无法认定某次 Desktop 启动是实际写入者。单独把版本号改回 2 会留下缺少 `path` 的记录，并可能丢失环境信息。

### 既有复现与恢复记录

| Web 宿主及数据 | 实际结果 |
| --- | --- |
| 旧 Web，隔离的新目录，分别启用和不启用插件 | 两组均能注册原生选择后端、工作区控制器和目录控制器。 |
| 旧 Web，不加载插件，使用 v3 工作区文件副本 | 出现版本不匹配。两个父控制器等待 `workspaceRegistry`，原生后端已存在，目录子控制器缺失。 |
| 旧 Web，加载插件，使用单目录 v2 副本 | 13 个工作区、140 条会话归属与原表一致。确认两条历史会话可来回切换，刷新后仍可切换。Windows 原生目录窗口能打开和取消。 |

140 是工作区成员关系条数，257 是复制的会话日志文件数。原始工作区文件哈希保持不变，未逐条打开全部历史会话。此前独立源码副本预构建后通过了 `pnpm check` 和 252 项测试。原工作区检查仍受已有 PPT 构建文件格式影响。尚未验证新建工作区持久化、真实 Electron 重载及两个基座的全流程兼容性。

## 支持范围

| 基座与工作区格式 | 当前策略 | 发布条件 |
| --- | --- | --- |
| Web `0.2.1-rc.3` + v2 或全新目录 | 现行基线，使用 [独立启动入口](../WEB.md) | 保留现有会话、选择器和插件启停回归 |
| Web `0.2.1-rc.3` + v3 | 禁止直接打开，单目录数据可一次性导入全新 v2 副本 | P1 已通过合成数据验证，实际导入须逐份预检和核对 |
| Desktop `0.4.0-rc.1` + v2 | 宿主具备向前改写能力，验证时仅使用可丢弃副本 | 验证升级、重启、数据保全和回退 |
| Web 或 Desktop `0.4.0-rc.1` + v3 | 候选目标，尚未认证插件 | 对照实际版本、依赖、类型和运行结果分别验收 |
| 未知版本、多资源环境、引用不完整的 v3 | 拒绝向 v2 自动转换，保留源目录 | 需要新版原生支持或经过评审的映射方案 |

## 分阶段实施

### P0 · 先阻止复发

1. **启动检查。** [Web 入口](../scripts/web.ts) 在安装插件或启动服务器前检查目录、工作区单元、CLI、实际解析到的基座包和编译产物中的存储版本。[基座检查](../packages/dsh-modeling-core/scripts/web-runtime.ts) 还会解析 Web Profile 及附加补丁，拒绝将存储和会话根目录重新指向其他位置。缺少工作区文件时允许基座初始化。遇到错误请按[启动说明](../WEB.md)处理。
2. **占用保护。** [目录检查和锁](../packages/dsh-modeling-core/scripts/web-home.ts) 使用基座的 `withFileLock` 在数据目录外互斥启动和导入。[启动器](../packages/dsh-modeling-core/scripts/launch-web.ts) 在持锁进程内运行 Web，直到退出。持锁进程被终止后，下一次启动仅在确认原 PID 不存在时自动接管。旧入口或外部 CLI 不受该锁约束。
3. **启动验收。** 调用基座公开的 `runProfile`，待其返回后通过 `ctx.get` 检查 `workspaceRegistry`、`workspaceController`、`sessionController`。配置或已加载目录选择后端时同时检查 `directoryPicker` 和 `directoryPickerController`。服务缺失时调用宿主的关闭接口，返回失败状态。就绪检查仅针对启动时刻。端口可访问、`--dump-config` 和 `modeling.ping` 只能分别证明部分链路可用。

**退出条件**：向旧 Web 提供 v3、损坏文件或被占用的目录时，宿主启动次数为零，原数据无变化。合法 v2 和空目录均可启动，插件开关不影响原生会话切换。

#### P0 验证记录 · 2026-12-29

在 Windows、Node.js 24.22.1、pnpm 11.28.5 和基座 `22ddee3` 上完成以下检查。测试使用隔离目录、合成会话和临时端口，未操作 3182。

| 验证项 | 实测结果 |
| --- | --- |
| [启动保护](../packages/dsh-modeling-core/tests/web-launch.spec.ts)与[导入回归](../packages/dsh-modeling-core/tests/import-web-home.spec.ts) | 10 项通过。覆盖空目录、v2、异常格式、目录与文件链接、导入中断、版本混用、路径重定向、互斥、陈旧锁和控制器缺失。 |
| 实际入口 | 在独立副本运行 `pnpm web`，v3、损坏 JSON、未知 v999 均以 1 退出，未创建 Profile，输入文件 SHA-256 不变。换用新目录运行 `pnpm web --dump-config`，三个建模包均在配置中，结束后释放锁。 |
| 宿主进程 | 空目录和已有 v2 均通过五项服务检查。锁中 PID 与监听进程一致，第二次启动被拒绝。强制结束后原目录可重启。用测试补丁停用 `workspace-controller` 时，启动器列出缺失的两个控制器并关闭实例，退出码 1。 |
| Chrome 客户端 | 隔离 Profile 关闭账号与模型设置引导，用 SSH 环境标志选择宿主自带的浏览式目录选择器。打开、取消、再次打开并添加测试工作区成功。对同一 v2 副本，分别启用和停用三个建模包，两组均完成跨工作区 A → B → A，刷新后再重复。逐次核对选中行和主区合成正文，建模入口数量分别为 1 和 0，两组均可打开和取消选择器。 |
| 全量检查 | 根目录 `pnpm check` 通过类型检查和 lint，在 `verify-invariants` 被已有 `.ppt-build-arch/` 下五个文件的格式问题阻塞。使用已有依赖和预构建产物的独立源码副本运行同一命令通过，六包合计 260 项测试。未更改检查规则。 |

本轮未复测 Windows 系统原生弹窗或 Electron。此前原生窗口记录见上文。外部写入者、v3 导入中断恢复和新版双端认证仍按 P1、P2 分别处理。

### P1 · 让导入可核对、可中断、可回退

1. 为 [导入脚本](../packages/dsh-modeling-core/scripts/import-web-home.ts) 增加只读预检。检查源宿主已停止写入，按平台规范比较目录真实路径，识别 Windows 大小写、短名、链接和重复归属。验证每个环境只有一个目录、无未完成变更、无悬空引用。遇到离线目录或缺失日志时列明原因，不自动重绑到其他工作区。
2. 在目标同卷的独立临时目录生成副本，核对源文件读取前后的一致性和目标清单，完成后独占发布。保留已有目标，禁止覆盖或拼接独立演进的日志。清单只记版本、计数和校验结果，不收录会话正文、密钥及授权令牌。
3. 分开验证工作区、会话日志、附件、Skill 和六个建模存储域。工作区 v2/v3 版本号不能代表其他域。特别检查历史工作流恢复时不会重复执行上传、推理等操作，仍须遵守 Root 授权和一次性令牌约束。
4. 扩展 [导入回归](../packages/dsh-modeling-core/tests/import-web-home.spec.ts)。在现有正常导入、拒绝覆盖、版本异常和资源歧义用例上，补充中途失败、源数据变化、路径别名、并发启动和导入后重启。只使用合成数据。

**退出条件**：成功导入后，工作区 ID、顺序、会话归属、置顶、归档和日志内容逐项可核对。失败时源目录和已有目标均不变，半成品不可启动。至少演练一次备份恢复。

#### P1 实施与验证记录 · 2026-12-30

已在 Windows、Node.js 24.22.1、pnpm 11.28.5 和基座 `22ddee3` 完成隔离验收。命令、备份和恢复流程见 [WEB.md](../WEB.md)。本轮未导入真实用户数据，未操作 3182，也未修改基座。

| 检查 | 可复核证据与结果 |
| --- | --- |
| 源端与工作区 | [映射检查](../packages/dsh-modeling-core/scripts/web-import-catalog.ts) 在真实路径上核对 v3 环境、成员和清单。用合成目录测试 Windows 大小写别名、联接点、缺失目录和损坏引用。使用基座同名 Windows 信号量模拟持锁，`pnpm web:import --check` 退出码为 1，释放后为 0。 |
| 会话及附件 | [会话检查](../packages/dsh-modeling-core/scripts/web-import-sessions.ts) 用固定版本的 Session codec 严格解码 v4 Zstandard 日志，核对独立头帧、ID、成员工作目录，拒绝缺失或损坏的日志。[数据清点](../packages/dsh-modeling-core/scripts/web-import-inventory.ts) 复核内容寻址附件的摘要，按目录计算会话、附件和 Skill 的文件数及摘要。 |
| 建模存储 | 导入和 Host 共享[六域定义](../packages/dsh-modeling-core/src/storage/domain-specs.ts)。对存在的域检查单元名称、版本、表名和每条记录。测试分别替换六个域的版本和记录，全部被拒绝。未创建的域在清单中以空摘要标识。 |
| 发布与恢复 | [导入测试](../packages/dsh-modeling-core/tests/import-web-home.spec.ts) 覆盖两个工作区、三条会话、复制中断、源文件增改、目标竞争、并发启动、重试和备份恢复。另用 CLI 将启动前备份复制到独立目录，`pnpm web:import --verify` 通过，恢复副本启动后，工作区表、清单和三份日志仍与备份逐字节相同。 |
| 重启 | 合成 v3 导入为 v2 后，在 3283、3284 依次启动并停止同一份副本，3285 启动并停止恢复副本。三次均通过五项原生服务检查。重启和备份恢复前后工作区与会话未被改写。 |
| 工作流 | [REG-04](../packages/dsh-modeling-core/tests/workflow-engine.spec.ts) 通过真实导入路径读取 WF-3 检查点。中断运行标为失败，待批请求在所属 Root 会话恢复。授权前模拟请求为零。上传和推理分开批准，校验审计记录和令牌核销，重启后无重复调用。未访问真实 GraphDB。 |
| 自动化 | 定向四个测试文件共 47 项通过。根目录 `pnpm check` 通过类型检查和 lint，随后被既有 `.ppt-build-arch/` 五个文件的格式问题阻塞。根目录单独运行 `pnpm -r build`、`pnpm -r test` 成功，六包 272 项全部通过。独立源码副本以 `pnpm install --offline --frozen-lockfile` 安装，`pnpm check` 全部通过，同为 272 项。 |

**边界**。预检验证可观察的锁和文件变动，源宿主仍须停写。会话日志仅支持此次验收的 v4 Zstandard 格式。附件与 Skill 的复制校验不包含扫描正文中的每一条外部链接或执行 Skill。测试卷未提供独立的 8.3 短名，短名展开使用 `realpathSync.native`，未实测此别名。POSIX 的 `flock` 与目录发布分支未在真实 POSIX 主机运行。新版 Web 与 Electron 仍属 P2。

### P2 · 验证新版接口，再决定是否统一基座

| 负责模块 | 需要核查的变化 | 验收证据 |
| --- | --- | --- |
| 依赖和构建 | 当前 DSH 包基线为 `0.2.1-rc.3`，Cordis 为 `4.0.5`。安装包中对应基座为 `0.4.0-rc.1`，Cordis 为 `4.3.0`。核对 peer、React 18、模块注入和外部依赖。 | 分别用两端匹配的真实类型构建，记录签名差异，不直接放宽版本范围。修复全新安装时 UI 声明未生成即被引用的检查顺序。 |
| UI 与可视化 | [工作台入口](../packages/dsh-modeling-visualizers/src/client/workbench/WorkbenchLauncherEntries.tsx)、[工作台](../packages/dsh-modeling-visualizers/src/client/workbench/ModelingWorkbenchPage.tsx)、设置页和模板 Dock 读取工作区投影及 Session 的 `cwd`。核对主目录与当前会话目录不一致时的行为。 | 多工作区、无目录、目录变化、切换和刷新均绑定正确会话。无法确认归属时禁止自动写入其他项目。 |
| Core 和协议 | 对照 [模板路径校验](../packages/dsh-modeling-core/src/transport/template-routes.ts)、Host 服务注入、存储生命周期、精确 POST 路由、SSE、工具和资源订阅。 | 不修改宿主源码，不接管原生 Typert 服务。跨工作区请求被拒绝，未经授权零请求，插件停用后无订阅或句柄残留。 |

**退出条件**：按仓库规则先做协议和类型检查，再做 Host 单测、Client 生命周期测试。运行 `pnpm check`，再使用独立 Web 与 Electron 测试 Profile 验证空库、历史数据、重启、插件启停与重载、目录选择及取消、新建工作区持久化、切换会话和打开对应工作台。两个版本的接口若有重大差异，单列评审后再调整基线和锁文件。

## 上线与回退

1. 上线前停止相关写入，分别备份默认 v3 目录和 Web v2 目录。两份数据自导入后独立演进。若两边都有新增记录，先做差异报告，再确认要保留的主副本，另一份只读归档。
2. 仅用副本运行新版原生升级。记录宿主构建号、插件版本、存储版本、清单比对结果和双端验收结论。失败时停止候选实例，保留其新增数据，恢复原基座配原目录。
3. 当前启动方式见 [WEB.md](../WEB.md)。`.dsh-web/` 已被 Git 忽略，删除仓库或清理忽略文件前需单独备份。导入程序不复制凭据，本机 Web Profile 单独引用原凭据文件。工作区内的实际项目文件也仍然共享，切换数据目录不会撤销对这些文件的修改。
