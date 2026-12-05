# 2026-12-05 中转与章节优化验证

适用版本：1.9.5-personal.dw-mcp.20261205.1。基线为 personal-custom 分支的 ebb692ab（已移除 dual-chat 和 writing-timer）。公开 TypeScript 参考源码为 1.9.2；本次补丁应用于实际 1.9.5 编译树，未用参考源码构建覆盖程序。

## 已通过的验证

| 检查 | 结果 |
| --- | --- |
| Node 原生回归 | 85 项通过，0 失败，0 跳过；含整个 Main 的语法检查及重复导入回归 |
| Relay Electron 隔离测试 | 39 个原生工具；拒绝未批准客户端；主写队列占用期间仍可续租、查询分片、提交并完成 SSE 回传 |
| Main/Core Electron 隔离测试 | 四文档原子提交、旧修订整批拒绝、预设读取与 Gem 导出通过；无 rendererErrors |
| 发行 ASAR 隔离测试 | 相同 Main/Core 场景通过；无 rendererErrors |
| 完整运行包校验 | 93 个允许文件通过校验 |
| 从官方 ASAR 重建 | 507 个应用文件一致；重建 ASAR 与验证过的发行 ASAR 哈希相同 |
| 原实施工作区的范围检查 | 31 个改动文件通过统一检查，ok:true，207.515 秒 |

原生测试使用已打补丁的隔离应用树；Electron 测试使用隔离数据目录与合成作品，不连接正式书稿。源码中的 node:test 用例需独立执行，不能用 Vitest 关联检查代替。

## 复现入口

先从官方 1.9.5 ASAR 与本仓库覆盖材料重建应用树，步骤见 [个人版说明](../PERSONAL.md)。将 DEEPWRITE_NATIVE_APPLICATION_TREE 指向该应用树；将 DEEPWRITE_SMOKE_ELECTRON 指向可用的独立 Electron 程序，再运行：

```text
node --test personal/external-control/*.test.mjs
node personal/external-control/relay-electron-smoke.mjs
node personal/external-control/electron-smoke.mjs
node tools/personal-package.mjs --verify <组装后的运行包目录>
node tools/control/cli.mjs check changed
```

提交钩子另外对实际暂存区运行统一检查。重建文件和分发文件的预期哈希见 personal/manifest.json。

## 未通过的全仓基线

原实施工作区运行 check all 未通过，不能视为全仓通过：

- lint、5 个类型工程、分层、文案、功能地图及仓库规则通过。
- 4,063 个既有文件存在 Prettier 格式差异；抽查未修改文件仅有 CRLF/LF 差异，未批量改写无关文件。
- 7,387 个参考源码测试中，useLazyFeatureControllers.test.ts 与 conversation-agent-rebuild.test.ts 首次有失败；这两个文件均无本次改动，随后单独重跑 9 项全部通过。

## 适用边界

本次未重新执行真实 Gemini 网页及全部模型供应商验收，也未测量“单章耗时减半”。Gem 指令与知识文件需由使用者导入；自动接单伴随程序及网页自动化未改动。人物和规则匹配为辅助，须检查 omitted/truncated；重启日志不能恢复已断开的 HTTP 请求。

源码上传不包含用户书稿、个人预设、团队、模型凭据、应用配置、截图、原始测试日志或本机备份。
