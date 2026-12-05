# 外部控制（MCP）

验证日期：2026-11-23（测试实例）。验证 CLI 的 `app call` / `agent` / `data` 本身就走这条通道。

本版移除 dual-chat 与 writing-timer。升级前备份程序及插件，将旧版这两个插件的程序目录移出安装目录，不要直接覆盖合并旧插件目录；保留用户历史、计时 data、模型、授权及书稿。常规 MCP.cmd 路径可不变；直接指向旧插件 mcp.cjs 的客户端须改用 MCP.cmd 或原生桥。不再需要 DEEPWRITE_DUAL_NATIVE_BRIDGE，不再提供 list_conversations、read_conversation 代理工具和双侧路由。两个插件已从当前发行材料中移除；本次本体优化同时更新 app.asar。history-list-recovery 保留，focus-mode 与 history-retention 按需启用。
Antigravity 选项验证于 2026-11-24（测试实例）。

## 1. 功能说明

允许本机的外部智能体操作 DeepWrite。支持 Claude Code、Codex、DeepSeek Harness、ZCode、Kimi Code、Antigravity 等。

外部智能体通过 MCP 桥接进程连到 App 的控制端点，个人运行包提供 39 个原生白名单工具（下文参考源码 CLI 清单仍为 25 项）：

- 读写作品和资料库
- 管理作品、文档、条目、团队
- 运行内置智能体并跟到结束、回答它的提问
- 从回收站恢复
- 重启软件（`restart_app`）：支持优雅保存后自动重连，也支持在卡死或明确允许打断任务时传 `force: true` 强启

桥接连接内置心跳保活（`externalControl.ping`）、空闲探活、断线安全重试（只读/幂等/未发包写入）与重启状态（`status: "restarting"`）跨实例衔接；主进程关闭后台渲染节流并在窗口关闭时自动拉起。

三条规则：

- 写入必须带版本号（`baseRevision`），不允许强制覆盖。
- 删除的内容进回收站，可以恢复。
- 作品被占用时返回 `external.busy`。

每个外部客户端第一次连接时需要用户批准。

## 2. 用户路径

1. 打开设置：头像菜单 →「设置」→「外部智能体」。
2. 打开「允许外部智能体操作软件」开关。
3. 在「接入方式」里选客户端标签页（Claude Code / Codex / …），复制或安装接入配置。
4. 在「操作指南 Skill」里给客户端安装 Skill。
5. 页面下方可以看到「已允许的智能体」「回收站」「最近操作」。

接入 Antigravity 时，在「接入方式」选「Antigravity」并复制配置，将 `deepwrite` 项合并进 `~/.gemini/config/mcp_config.json` 的 `mcpServers`。在「操作指南 Skill」点 Antigravity 对应的「安装」，即可将指南放到 `~/.gemini/config/skills/deepwrite/SKILL.md`。

## 3. 前后端对应

**Renderer**

- 设置面板：`extras/external-control/ExternalControlSettingsPanel.vue`
- 窗口侧的执行与跟踪：
  - `useExternalControlBridge.ts`（处理窗口请求，例如打开作品、运行智能体）
  - `tracked-run.ts`（把对话状态换算成 `get_agent_run` 的状态）
  - `tool-usage.ts`

**契约**

- `packages/contracts/src/external-control/`：
  - 工具清单 `tools.ts`
  - 工具参数 `read-tools.ts`、`write-tools.ts`、`run-tools.ts`
  - 通信协议 `protocol.ts`

**Main（extras）**

`extras/external-control/` 下的文件：

| 文件 | 职责 |
| --- | --- |
| `control-server.ts` | 控制端点（unix socket，Windows 上是命名管道） |
| `control-paths.ts` | 端点目录；开发版可以用 `DEEPWRITE_CONTROL_DIR` 改 |
| `client-approval.ts` | 客户端批准 |
| `tool-routes.ts` | 工具白名单与分发 |
| `*-tools.ts` | 各工具的实现 |
| `audit-log.ts` | 审计日志 |
| `trash-store.ts` | 回收站 |
| `bridge-entry.ts` | MCP 桥接进程，由外部客户端启动 |
| `skill/SKILL.md` | 给外部智能体的操作指南 |

**数据位置**

- 控制端点
  - 正式版：`~/.deepwrite/control/`
  - 开发版：`~/.deepwrite/control-dev/`
  - 测试实例：`~/.deepwrite-test/<环境>/control/`
- 客户端批准：`config/external-control.json`。`env seed` 会预先批准 `deepwrite-ctl`。
- 审计：`profile/logs/external-control.jsonl`，只记写入类工具，且只记 id。
- 回收站：`profile/external-trash/`。

## 4. 用验证 CLI 驱动

```bash
pnpm -s ctl app tools                                    # 25 个工具，取自契约源码
pnpm -s ctl app tools write_document                     # 单个工具的参数结构
pnpm -s ctl app tools restart_app                        # 重启工具的参数结构
pnpm -s ctl app call get_app_status
pnpm -s ctl app call list_works
pnpm -s ctl app call read_document --args '{"workId":"<id>","documentId":"<文档id>"}'
pnpm -s ctl app call write_document --args '{"workId":"<id>","documentId":"<文档id>","content":"……","baseRevision":"<read_document 返回的 revision>"}'
pnpm -s ctl app call list_trash
pnpm -s ctl logs tail --source external-control          # 审计记录
```

**拒绝路径**：用旧的 `baseRevision` 写入，应被拒绝，且原文不变。

```bash
pnpm -s ctl app call write_document --args '{"workId":"<id>","documentId":"<文档id>","content":"x","baseRevision":"v1:0:00000000"}'
# 退出码 1，error.details.code 为 external.stale_revision；审计日志记一条 result=external.stale_revision
```

## 5. 注意事项

- **改工具或错误码要同步 Skill。** 同步更新 `extras/external-control/skill/SKILL.md`，契约测试也要跟上（见 AGENTS.md）。
- **测试实例和开发版互不相通。** 测试实例只监听自己的端点；`deepwrite-dev` 这个 MCP 连的是开发版端点（`~/.deepwrite/control-dev/`）。
- **已知的对外状态问题（2026-11-23，已交给修复线程）：**
  - 学术写入冲突时，`get_agent_run` 仍报 `completed`，`changes` 里也照样列出文档。
  - 自动审批收尾时，会短暂报 `waiting_for_user`。
  - 长篇的 `read_document` 返回的 title 是文件路径。
- **控制接口不能改长篇和剧本杀的结构。** `manage_document` 只支持短篇、剧本、学术。
- **审计日志会自己截短。** 只保留最近 1000 条；`logs` 发现文件变短时会从头读，并在 `notes` 里注明。

## 1.9.5 个人运行包的 DW 读取工具

公开 TypeScript 参考源码仍为 1.9.2；1.9.5 运行包由 personal/customizations.json.gz 记录真实编译覆盖，工具与协议继续由原 external-control 桥接入口暴露。personal/external-control/ 下保留独立读取模块、契约及原生集成测试。

新增 list_dw_presets、compile_dw_preset、get_agent_team_member。list_agent_teams 的 includePrompts:false 提供轻量名册；默认完整 settings 行为保持兼容。预设编译使用包内原生 DW 选择器及编译器，服务端支持 @ref: 文档与关联素材、Unicode tail 及目标 revision。四项工具均 READ_ONLY，直接并发 dispatch。

轻量名册中的 description 是最多 120 UTF-8 字节的预览，dwPresetSummary 最多 180 字节；省略号计入上限。单成员工具与默认完整团队读取继续返回完整描述。

在提取并应用覆盖的 1.9.5 application-tree 上设置 DEEPWRITE_NATIVE_APPLICATION_TREE 后，运行 node --test personal/external-control/*.test.mjs；组装完整包后继续用 tools/personal-package.mjs --verify 校验。测试仅使用隔离合成资料。

## 1.9.5 个人运行包的子智能体本地桥

修订 `.20261204.1` 包含 list_subagent_relay_tasks、claim_subagent_relay_task、submit_subagent_relay_task；修订 `.20261205.1` 的原生桥共 39 项。MCP.cmd 直接启动原生桥，所有 Relay 工具都走原生桥。当前安装包已移除 dual-chat 和 writing-timer。公开 1.9.2 的 TypeScript 工具目录不包含此运行包覆盖。

DeepWrite.exe 本体的服务默认关闭，仅设置 DEEPWRITE_SUBAGENT_RELAY=1 时在 127.0.0.1 启动。Start-DeepWrite.cmd 在该变量未定义时默认设为 1；外部预设 DEEPWRITE_SUBAGENT_RELAY=0 可覆盖并关闭服务。给子智能体单独配置 `http://127.0.0.1:18960/v1`、模型 gemini-web-relay、密钥 dw-local-relay（可用环境变量替换）。主智能体使用常规模型，原生编译器完成 DW 预设与世界包拼装；MCP 客户端领取完整 webPrompt 并回传结果。配置步骤、分段限制、重领及回退说明见 PERSONAL.md。

实现位于 personal/external-control/：subagent-relay.mjs 管理 HTTP/SSE、队列和恢复记录，relay-contracts.mjs 定义严格 Zod 输入，apply-relay.mjs 对真实 1.9.5 registry/Main 应用补丁，apply.mjs 统一复制模块并向 Main/Renderer Skill 追加指南。claim/submit 仍走已有客户端批准和写类审计，但加入 concurrent 白名单，直接操作 broker，避免主智能体等待子智能体时被 queueExternalOperation 阻塞。新增专用任务通知复用系统 presenter，遵循通知开关。

1.9.5 编译树核对：父运行有子任务时暂停空闲计时；子任务默认超时 60 分钟，可按成员配置覆盖；连接探针默认 15 秒 abort 加 1 秒宽限；中文成员后缀实际为 `【当前子智能体：名称 / id】`，同时兼容 ASCII 中英文形式。原生 OpenAI completions 固定 stream:true，SSE data.error 会变成模型错误。stream:false 仅为兼容接口，挂起期间无心跳，客户端可能自行超时。任务元数据和提交分片持久化，重启后未完成任务标记 interrupted，原调用仍须重新派发。

隔离验收命令（先提取并应用覆盖，严禁连接正式安装）：

```powershell
$env:DEEPWRITE_NATIVE_APPLICATION_TREE = 'C:/build/rebuilt/application-tree'
node --test personal/external-control/*.test.mjs
node personal/external-control/relay-electron-smoke.mjs
node personal/external-control/electron-smoke.mjs
node tools/personal-package.mjs --verify C:/build/DeepWrite-Personal
```

Relay Electron 冒烟验证真实 Main/MCP 授权、拒绝未批准客户端、主动持有外部操作队列并保留合成活动 run，确认 claim/submit 能完成 SSE 回传。合成模型验收不等于真实 Gemini 网页或所有模型供应商测试；完整覆盖记录在每次交付的 VERIFICATION.md。


## 2026-12-05 个人版章节与中转优化

本节对应真实 1.9.5 编译补丁 [apply-optimizations.mjs](../../personal/external-control/apply-optimizations.mjs)、[apply-relay.mjs](../../personal/external-control/apply-relay.mjs)，参考源码版本保持不变。新增 renew_subagent_relay_lease、get_subagent_relay_submission、export_member_gem、export_gem_bundle、prepare_chapter_context、commit_chapter，原生工具总数 39。

[relay-storage.mjs](../../personal/external-control/relay-storage.mjs) 保存元数据日志和分片，[subagent-relay.mjs](../../personal/external-control/subagent-relay.mjs) 管理租约、续传、静态指纹和严格匹配的增量历史。[gem-context.mjs](../../personal/external-control/gem-context.mjs) 和 [preset-read-tools.mjs](../../personal/external-control/preset-read-tools.mjs) 按团队原生预设导出 Gem。[chapter-tools.mjs](../../personal/external-control/chapter-tools.mjs) 聚合材料，并通过 Core 的 long.applyOperations 原子写入；expectedUpdatedAt 补丁在 Core 项目锁内检查每个文档的修订。完整用法与边界见[中转优化说明](../../docs/relay-optimizations.md)。

验证：指定 `DEEPWRITE_NATIVE_APPLICATION_TREE` 为应用了补丁的隔离应用树，再运行 node --test personal/external-control/*.test.mjs 和 [Relay Electron 冒烟脚本](../../personal/external-control/relay-electron-smoke.mjs)；正式数据不参与测试。
