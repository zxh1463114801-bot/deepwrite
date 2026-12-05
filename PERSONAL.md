# DeepWrite 1.9.5 个人定制版

版本：**1.9.5-personal.dw-mcp.20261205.2**，Windows x64，基于官方测试安装包 `DeepWrite-1.9.5-win-x64-test.exe`。

本版移除 dual-chat 与 writing-timer。升级前备份程序及插件，将旧版这两个插件的程序目录移出安装目录，不要直接覆盖合并旧插件目录；保留用户历史、计时 data、模型、授权及书稿。常规 MCP.cmd 路径可不变；直接指向旧插件 mcp.cjs 的客户端须改用 MCP.cmd 或原生桥。不再需要 DEEPWRITE_DUAL_NATIVE_BRIDGE，不再提供 list_conversations、read_conversation 代理工具和双侧路由。两个插件已从当前发行材料中移除；本次本体优化同时更新 app.asar。history-list-recovery 保留，focus-mode 与 history-retention 按需启用。
网页自动接力发行包及首次配置见 [网页使用指南](https://github.com/zxh1463114801-bot/deepwrite/blob/personal-custom/docs/web-relay.md)；伴随程序源码见 [gemini-auto-relay](https://github.com/zxh1463114801-bot/deepwrite/tree/personal-custom/companions/gemini-auto-relay)。发布包只带程序和通用源码，使用者自行导入自己的预设、团队及配置。

## 启动

完整解压网页接力发行包，运行其中 **DeepWrite/Start-DeepWrite.cmd**。完整包包含 Electron、应用、插件宿主和三个插件，DeepWrite 本体无需另装 Node.js。启动前正常退出其他 DeepWrite 窗口，避免单实例机制转交给旧进程。自动接单伴随程序位于同级 gemini-auto-relay，需单独完成首次配置。

标准用户目录和用户自选作品目录继续由 DeepWrite 管理。完整包不包含私人作品、会话、模型密钥、同步凭据或外部智能体授权。默认启用 history-list-recovery；focus-mode 和 history-retention 按需开启。dual-chat 与 writing-timer 已移除。

## 已迁移的定制

| 定制 | 1.9.5 行为 |
| --- | --- |
| 外部 MCP | 原生桥直连 39 个工具，包含 DW/团队读取、子智能体接单回传及长篇结构 |
| 子智能体本地桥 | Start-DeepWrite.cmd 默认启用，可预设环境变量为 0 关闭；启用后挂起本机 OpenAI 请求，经既有 MCP 接单、分段回传并唤醒子智能体 |
| 文档并发 | 内置和多个外部智能体可处理不同文档；同文件旧修订、未保存草稿仍受保护 |
| 长篇结构 | 查询与批量修改分卷、剧情、章卡、事件、伏笔、人物和世界观，保留影响确认与回滚保护 |
| 历史性能 | 大详情使用 Worker 解码，保留容量与取消保护，外部任务状态避免深监听 |
| 历史恢复 | 加载失败后恢复轻量历史列表，原始会话不删除 |
| 个人插件 | 插件宿主、历史列表恢复、可选专注模式和历史清理 |
| 后台与同步 | 关闭后台节流，保留默认关闭的个人设备同步及清单读取优化 |

保留官方 1.9.5 历史格式的 dwPreset 和 proposalOutcomes 字段。整部作品或资料库删除、还原点回滚、全局团队变更和重启仍保留运行状态保护。

## MCP

支持批处理入口的客户端可直接运行完整路径 MCP.cmd。使用可执行入口时，将 DeepWrite.exe 作为 command，完整路径 resources/app.asar/out/main/extras/external-control/bridge-entry.js 作为参数，设置 ELECTRON_RUN_AS_NODE=1。先启动应用并按实际客户端批准授权。

## 重建

公开官方源码截至本次查询仍标记 1.9.2，因此不将该源码声称为 1.9.5。此次使用安装包内的真实 1.9.5 应用与运行时，逐项迁移个人 1.9.2 的编译后定制。直接 pnpm build 仍仅构建参考源码。

personal/customizations.json.gz 是压缩 UTF-8 JSON，含定制覆盖文件、插件与迁移参考；每项有路径、SHA-256 和 Base64 内容。personal/manifest.json 固定官方安装包、原版 ASAR、定制 ASAR、全部应用文件和运行时白名单的哈希。提取材料：

    node tools/personal-package.mjs --materials C:/build/personal-materials

从未修改的官方 1.9.5 app.asar 重建（输出目录必须不存在）：

    node tools/personal-package.mjs --base-asar C:/original/resources/app.asar --out C:/build/rebuilt --asar-module C:/dependencies/@electron/asar/lib/asar.js

本次优化使用本机已有 @electron/asar 3.4.1 重建。不同 ASAR 工具版本可能生成不同容器字节，文件白名单和内容哈希仍须一致。组装与验证完整目录：

    node tools/personal-package.mjs --runtime C:/original/DeepWrite --app-asar C:/build/rebuilt/app.asar --out C:/build/DeepWrite-Personal
    node tools/personal-package.mjs --verify C:/build/DeepWrite-Personal

## 验证与边界

已验证实际插件 Node 回归、真实新版 Core 并发与修订保护、Worker 加载及新历史字段、全应用模块链接，以及此前隔离 Electron 的 MCP 操作、草稿保存和关闭重开；本版结果以本次交付验证报告为准。准确计数和结果见 personal/manifest.json 的 verification 与交付目录验证报告。

私有同步依赖原有受限服务端形状；本次验证保留代码与默认关闭状态，没有连接真实同步端执行同步。模型验收使用合成响应，不代表所有第三方模型供应商都已实测。公开包不携带本机账号或运行授权。

上游自动更新可能覆盖个人定制。后续更新继续使用个人版；回退时正常关闭应用，再恢复升级前备份的程序及插件代码。现有作品与用户配置不由回退脚本覆盖。

## 许可证

保留上游 LICENSE、NOTICE、LICENSES/Apache-2.0.txt 及 Electron/Chromium 第三方声明，遵守原有许可证。定制材料维护于 personal-custom 分支；完整包与自动接单伴随程序从本仓库 Releases 获取。

## DW 预设与团队按需读取

list_dw_presets 提供库与团队预设目录；compile_dw_preset 复用原生 DW 编译器，支持服务端 @ref: 文档/关联素材拼装、tail、variants 覆盖和目标文档 revision。实验开关关闭时仍可读取和编译。list_agent_teams 支持 includePrompts:false 轻量名册；get_agent_team_member 按 ID 或名称读取单个成员。新增读取能力并发执行，不进入写队列。MCP.cmd、连接配置和协议版本保持一致。

轻量名册的成员 description 最多 120 UTF-8 字节、dwPresetSummary 最多 180 字节，含省略号且不截断 Unicode 字符；get_agent_team_member 与默认完整团队读取保留完整描述。

本次仅扩展官方 deepwrite.dw-preset（schemaVersion 1），没有包含酒馆代码。personal/external-control/ 保留源码与 node:test 测试；以 DEEPWRITE_NATIVE_APPLICATION_TREE 指定提取后的 1.9.5 树进行验证。独立测试包括真实原生编译器与 Core 修订号写入，不调用远端模型。

## 子智能体本地桥（Subagent External Relay）

DeepWrite.exe 本体的桥接服务默认关闭；Start-DeepWrite.cmd 在未定义 `DEEPWRITE_SUBAGENT_RELAY` 时默认设为 `1` 启用。正常退出运行包后，再运行 Start-DeepWrite.cmd；如需关闭，先在启动终端设置 `DEEPWRITE_SUBAGENT_RELAY=0`，启动器会保留外部设置。可选 `DEEPWRITE_SUBAGENT_RELAY_PORT` 默认 18960，`DEEPWRITE_SUBAGENT_RELAY_KEY` 默认 `dw-local-relay`。端口冲突不会退出应用，错误可从 list_subagent_relay_tasks 的 relay.error 查询。端口 0 仅供隔离测试随机分配。

主智能体继续使用常规模型；仅给指定子智能体绑定 OpenAI Chat Completions 配置：地址 `http://127.0.0.1:18960/v1`、模型 `gemini-web-relay`、API Key 与上述密钥一致。连接测试直接返回 OK，不产生待接单任务；拉取模型列表返回 gemini-web-relay。原生运行时自行完成 DW 预设和世界包拼装，不需要手工再编译一份提示词。

在已批准授权的 MCP 客户端中执行以下流程：

1. list_subagent_relay_tasks 查看监听状态、待接单数量与 oldestPendingAgeSec。
2. claim_subagent_relay_task 无参领取最早任务，保存 taskId 和 claimToken，按完整 webPrompt 生成。第二个会话无参接单不会领取已经被占用的任务；刷新后可用 claimToken 恢复，令牌丢失时显式指定 taskId 和 reclaimClaimed:true，旧令牌随即失效。
3. submit_subagent_relay_task 带 taskId、claimToken 和完整 content 回传。DW 预设必须保留成对的 `<推演>...</推演>` 与 `<交付>...</交付>`；不得只交摘要。常规工具子智能体可用 toolCalls 回传允许的工具调用。

单次 content 上限 60,000 字符。长稿按 partIndex 0 起连续提交，非末段 final:false，末段 final:true；最多 20 段、总计 400,000 字符。可用 contentChars 核对拼接长度（JavaScript 字符串 length，包含 UTF-16 代理对的两个码元）。标签缺失、长度不一致或分段乱序时 accepted:false，连接继续等待修正。仅在整段正文被一层 Markdown 围栏包裹且含交付标签时去掉最外层围栏，其余正文和标签原样传回。生成失败可提交 error；DeepWrite 停止任务后再提交会返回 cancelled，不会复活任务。

claim/submit 保留写类授权和审计，同时显式绕过外部写队列，允许等待子智能体的主智能体得到回传。服务仅监听 127.0.0.1，校验 Host、拒绝任何 Origin、模型与生成接口要求 Bearer 密钥且没有 CORS。每次 JSON 请求体最多 16 MiB；health 仅公开计数。没有网页访问、Cookie 读取或网页自动化。

真实 1.9.5 的原生 OpenAI completions 路径使用 stream:true；桥每 5 秒发 SSE 注释保活，HTTP 断开即取消。兼容的 stream:false 无法发送心跳，可能受客户端 headersTimeout 影响，relay.nonStreamingWarning 会提示该限制。1.9.5 的连接测试默认 15 秒发出 abort，另有默认 1 秒宽限；子智能体默认超时 60 分钟，可由运行时配置覆盖，桥等待上限也可用 DEEPWRITE_SUBAGENT_RELAY_TIMEOUT_MS 调整。

待接单时复用系统任务通知，遵循设置中的任务通知开关；即使窗口正在使用也可提示。超过 DEEPWRITE_SUBAGENT_RELAY_PENDING_WARN_MS（默认 10 分钟）未领取时再次提醒。系统可能限制通知显示；MCP 列表可随时查询状态。任务元数据和已接收分片持久化；重启记录为 interrupted，需主智能体重新派发未完成任务。最近200条结束记录最多保留24小时。

此应用已完成真实 Gemini 网页接力验收；公开伴随程序另外支持首次设置安装路径和专用对话地址。使用者的模型、浏览器登录及 MCP 批准仍需自行配置，未验证所有远端模型。回退前正常关闭运行包，恢复自己备份的 app.asar、personal 材料与插件代码，无需覆盖作品或用户配置。具体边界见网页使用指南。



本次公开优化包括少一个 MCP 代理进程层、删除失效 iframe 访问，以及 dispose 后的 UI guard；没有据此承诺整体性能提升。

## 2026-12-05 可靠性与效率优化

本次只改DW本体、外控MCP和通用Gem指令，不改自动接单伴随程序、浏览器扩展或网页自动化。详细操作、边界及回滚见 [中转优化说明](docs/relay-optimizations.md)，测试范围与未通过的全仓基线见 [验证说明](docs/relay-optimizations-verification.md)。新增6个MCP工具，原生共39个。旧客户端不传新参数仍获得完整提示。

领单默认租约15分钟，renew_subagent_relay_lease及有效分片提交续期，不延长整个请求超时。get_subagent_relay_submission读取已持久化分片；重复同一分片幂等，不同内容报冲突，已保存末段可用原内容及final:true确认完成。建议每段15000个UTF-16码元；contentChars表示整篇总长度。正常退出与异常重启均记录restart中断，下次启动通知一次。取消后使用有效令牌提交的正文保存至用户目录subagent-relay/orphans，不能唤醒已取消的请求。

export_member_gem和export_gem_bundle输出同源指令、知识文件及指纹。prepare_chapter_context聚合章节材料和修订号；commit_chapter通过原生Core事务一次提交正文和附属文档，事务内同时检查各修订号与内容哈希。人物和规则的自动匹配仅是辅助，请检查omitted并按需传入明确ID。
