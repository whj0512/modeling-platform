# 在本机启动建模 Web

遇到会话列表为空或 `directoryPickerController` 不可用时，先查看[工作区故障分析与版本兼容计划](docs/workspace-version-compatibility.md)。已有 `.dsh-web/` 的环境直接启动即可，无需重新导入。

在本仓根目录运行 `pnpm web --port 3182`。首次启动前先用 `pnpm install --frozen-lockfile` 和 `pnpm -r build` 构建插件。启动脚本默认使用相邻的 `../deepseek-harness` 下已构建的 CLI，可通过 `DSH_HARNESS_ROOT` 指定基座目录。

脚本仅为本次启动设置 `DSH_HOME`，在本仓 `.dsh-web/` 中使用独立的 Web Profile，首次启动自动安装本地插件。此目录包含私人数据，已从 Git 排除。清理忽略文件或移除仓库前请单独备份。Web 和 Desktop 的会话、工作区列表、Skill 与建模记录各自保存。两端仍指向相同的实际项目文件。

## 启动与故障排查

首次改用本入口前，请先停止仍在写入同一目录的旧进程。看到 `[modeling-web] 就绪` 后再使用页面。宿主可能先打印访问地址，随后因服务不完整而退出。可用 `pnpm web --dump-config` 检查插件树，该命令不做服务验收。

| 提示或现象 | 处理方式 |
| --- | --- |
| 基座版本不兼容 | 将 `DSH_HARNESS_ROOT` 指向已构建的 `22ddee3`。启动器核对 CLI、运行时、Web、工作区包 `0.2.1-rc.3`、Cordis `4.0.5` 和工作区构建产物的 v2 声明。 |
| 工作区版本、结构或路径错误 | 保留原文件，检查 `.dsh-web/storages/workspace.json` 和 Profile 的存储路径。恢复独立目录和有效 v2 备份。v3 请按下节导入。不要用链接共享目录或改写版本号。 |
| 无法取得 Web 目录锁 | 同一台电脑上的 `pnpm web` 和 `pnpm web:import` 共用仓库根目录的 `.dsh-web.lock`。先检查记录的 PID，停止对应写入进程后重试。确认 PID 已退出时启动器自动接管。若锁为空、PID 被复用或权限异常，先人工确认没有写入者再处理锁。切勿在运行中删锁。 |
| Web 服务未就绪 | 查看缺失服务和此前第一条启动错误。启动器检查工作区注册表、工作区及会话控制器，配置目录选择时还检查后端和选择器控制器。失败会关闭该实例并返回非零退出码。 |

锁仅约束使用上述入口的本机进程。旧脚本、直接运行 Harness CLI、Desktop 和其他机器上的进程均可绕过它。不要将这些进程的 `DSH_HOME` 指向同一可写目录。此入口不支持用 `--from-default-profile` 重置配置。

## 从 v3 工作区导入一次

基座 `22ddee3` 使用 v2 工作区表。直接打开 v3 时，启动日志会出现 `stored version 3 != expected 2`，导致会话列表为空，添加工作区时报 `directoryPickerController` 不可用。

仅在需要从 v3 创建新副本时执行以下流程。已有可用的 `.dsh-web/` 无需重导。先完成依赖安装和构建，再关闭所有写入源目录的 Web、Desktop 和其他宿主，暂停同步，单独备份源目录。预检会探测源锁，Windows 检查本机会话信号量，POSIX 检查现有会话锁时需要 `flock`。它无法发现所有绕过锁的写入者。请保持源目录离线直至校验完成。

在 PowerShell 中依次执行，每步退出码为 0 后再继续。省略源路径时使用 `DSH_HOME` 或用户目录下的 `.dsh`。

```powershell
$source = 'D:/path/to/source-home'
pnpm web:import --check "$source"
pnpm web:import "$source"
pnpm web:import --verify "$source"
```

- `--check` 只读检查源数据，不安装插件或创建目标。要求 v3 已初始化，每个环境只关联一个可访问的绝对目录。目录链接、重复归属、悬空引用、置顶与归档冲突、日志缺失或目录不符均会中止。先恢复原路径、日志或备份，切勿手改版本号、移除会话来跳过预检。
- 正式导入只接受尚不存在的目标，持有与 Web 相同的目录锁。脚本在同卷暂存，逐文件核对 SHA-256，复查源文件身份、时间、目录清单和锁，随后发布。支持当前基座的 `session.v4.jsonl.zstd`，不自动迁移其他日志代际。会话、附件、Skill 和六个建模存储域单独核对，未使用的域可以不存在。Profile、根凭据和缓存不随副本迁移。
- `--verify` 将未启动副本与原始 v3 源重新比对，检查完整的工作区投影、逐文件内容和 `web-import.json`。清单只有版本、计数和摘要。副本本身仍含私人数据。正式启动会生成配置和新记录，之后不能再要求副本与原始导入逐字节一致。

### 中断与恢复

1. 校验成功后、首次启动前，将整份 `.dsh-web/` 复制到独立备份目录。可用 `pnpm web:import --verify "$source" "D:/backup/web-before-start"` 复核。随后正常运行 `pnpm web --port 3182`。
2. 导入中断时先确认所有相关进程已停止。保留并隔离 `.dsh-web.import-*`、含 `.importing` 的目录或带 `.dsh-web.publishing` 标记的目标。先核查并移走中断现场，再向不存在的目标重新导入。不要移除标记后直接启动半成品。
3. 回退前停服并完整保留当前目录及新增记录。将已核验的启动前备份复制回空缺的 `.dsh-web/`，原始源未变时再执行一次 `--verify`，通过后启动。若源端或目标端已独立演进，应分别保留两份历史，禁止覆盖或拼接日志。此流程不回滚共享项目文件或外部 GraphDB 写入。
