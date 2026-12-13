# 建模平台扩展示例

先在仓库根目录执行 `pnpm -r build`，在已启用建模组合包的测试 Profile 安装 `dsh plugin --profile web add ./examples/dsh-modeling-sample-ext`。

打开内容为 `{"sampleReport":"样例报告内容"}` 的 JSON 文件，查看「示例报告」。工作流目录会出现 `sample-review`，手动输入 `/` 可选择该模板。执行示例需要原生只读 Skill `relations-query`，门禁检查其退出码。停用示例插件会注销视图、工作流模板和评估器。
