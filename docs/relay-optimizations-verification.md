# 2026-12-05 中转与章节优化验证

适用版本：1.9.5-personal.dw-mcp.20261205.2。本次边界修复基于 personal-custom 分支的 4b97509c，继续保留已移除 dual-chat 和 writing-timer 的状态。公开 TypeScript 参考源码为 1.9.2；补丁应用于实际 1.9.5 编译树，未用参考源码构建覆盖程序。

## 本次修复

- 静态指纹缺失或失配时，续轮也返回完整系统规则和历史。
- 已保存末段可用相同序号、内容及 final:true 确认完成，继续检查总字数和标签，不能用早期分片截断结果。
- 正文逐层剥离外围包装，保留内部代码块，拒绝不完整或嵌套错误的开头推演块。
- 有效分片和相同分片重试刷新租约，错误提交不续租，整体超时保持独立。
- 正常退出也记录 restart 中断，启动通知只消费一次，令牌哈希和分片仍可用于迟到正文保存。

## 已通过的验证

| 检查 | 结果 |
| --- | --- |
| Node 原生回归 | 96 项通过，0 失败，0 跳过；修复前回归测试已复现原问题 |
| Relay Electron 隔离测试 | 39 个原生工具；拒绝未批准客户端；主写队列占用期间验证分片自动续租、已保存末段完成确认和无重复 SSE 回传 |
| Main/Core Electron 隔离测试 | 嵌套围栏清理、四文档原子提交、旧修订整批拒绝、预设读取与 Gem 导出通过；无 rendererErrors |
| 发行 ASAR 隔离测试 | 相同 Main/Core 场景通过；无 rendererErrors |
| 完整运行包校验 | 93 个允许文件通过校验 |
| 从官方 ASAR 重建 | 507 个应用文件一致；重建 ASAR 与验证过的发行 ASAR 哈希相同 |
| MCP.cmd 与包完整性回归 | 2 项通过；验证 39 个工具、移除插件状态，以及篡改文件拒绝 |
| 本次范围检查 | 15 个改动文件通过统一检查，ok:true，314.612 秒；代码提交钩子另通过同范围检查，205.884 秒 |
| 本机安装核对 | 安装、构建、重建及完整包的 ASAR 哈希一致；重启后界面就绪，39 个工具可用 |

修复版 ASAR SHA-256：`6e5af81748f6c9464e3e43a84ad66f63a1790a38701c797937848d9a134f78dd`。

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

## 本次全仓检查与既有基线

边界修复后首次执行 `check all`，耗时 1157.157 秒，结果为 `ok:false`，未跳过检查步骤：

- 格式、lint、5 个类型工程、分层、文案、功能地图及仓库规则全部通过，格式问题为0。
- 7,387 个参考源码测试中仍有2项首次失败，位于 `apps/desktop/src/renderer/src/composables/useLazyFeatureControllers.test.ts` 和 `packages/pi-runtime-adapter/src/conversation-agent-rebuild.test.ts`。
- 两个文件与修复基线4b97509c无差异，且与上一轮失败位置一致；本轮单独重跑9项全部通过。单独通过不改变全仓首次运行失败的结果。

上轮实施工作区记录过4,063项格式差异；这不是本轮修复工作区的检查结果。本次没有批量格式化或改写这些无关文件。验证文档及最终清单另经范围检查。

后续修复把两项测试的重型依赖加载移出测试计时，并让 `check all` 在测试失败时保留完整进程输出。重新运行 `node tools/control/cli.mjs check all --stream`，耗时 1062.595 秒，返回 `ok:true`。全部检查步骤通过，1,069 个测试文件共 7,370 项通过、19 项跳过、0 项失败，包括新增的两项诊断回归。此轮变更仅涉及参考源码的测试、检查工具及其说明，运行包仍使用上文的 ASAR。

## 适用边界

本次未重新执行真实 Gemini 网页及全部模型供应商验收，也未测量“单章耗时减半”。Gem 指令与知识文件需由使用者导入；自动接单伴随程序及网页自动化未改动。人物和规则匹配为辅助，须检查 omitted/truncated；重启日志不能恢复已断开的 HTTP 请求。

源码上传不包含用户书稿、个人预设、团队、模型凭据、应用配置、截图、原始测试日志或本机备份。
