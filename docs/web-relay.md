# 网页预设与子智能体自动接力

Windows x64 发行包 `web-relay-20261204.2` 使用应用 `1.9.5-personal.dw-mcp.20261204.1`，另附可独立配置的 Gemini 网页自动接单伴随程序。

本版移除 dual-chat 与 writing-timer。升级前备份程序及插件，将旧版这两个插件的程序目录移出安装目录，不要直接覆盖合并旧插件目录；保留用户历史、计时 data、模型、授权及书稿。常规 MCP.cmd 路径可不变；直接指向旧插件 mcp.cjs 的客户端须改用 MCP.cmd 或原生桥。不再需要 DEEPWRITE_DUAL_NATIVE_BRIDGE，不再提供 list_conversations、read_conversation 代理工具和双侧路由。两个插件位于外部插件目录，app.asar 与上一版字节相同。history-list-recovery 保留，focus-mode 与 history-retention 按需启用。

## 下载与启动

从本仓库 Releases 下载完整 ZIP，完整解压，运行 `DeepWrite/Start-DeepWrite.cmd`。网页或其他 MCP 客户端继续连接 `DeepWrite/MCP.cmd`。包内含 Electron，DeepWrite 本体无需另装 Node.js；自动接单伴随程序需要 Node.js 24.2 或更高版本。

只发布程序、通用源码和说明。使用者自行导入自己的 DW 预设及团队，配置模型和 MCP 客户端；软件包不包含作者的预设、团队、作品、聊天、模型密钥、授权、浏览器数据、对话地址或设备同步配置。程序内原有上游界面和内置模板保留。

## 能力

| 工具或组件 | 行为 |
| --- | --- |
| `list_dw_presets` | 列出预设库与启用团队的原生 DW 预设、模式及变体目录 |
| `compile_dw_preset` | 原生编译器解析 `@ref:` 文档/关联素材、Unicode tail、变体覆盖和目标文档 revision |
| 团队读取 | `includePrompts:false` 轻量名册；`get_agent_team_member` 按需读取一个成员完整提示词 |
| 本地接力桥 | 主智能体调用指定子智能体，OpenAI 兼容请求等待网页 MCP 领取和回传 |
| 自动接单扩展 | 后台发现 pending 后向专用 Gemini 对话发送通用接单指令 |
| MCP | 原生桥直连 33 项工具，MCP.cmd 直接启动原生桥 |

本版移除 dual-chat 与 writing-timer，保留文档修订保护、历史加载和其余三个插件。`Start-DeepWrite.cmd` 默认启用接力桥；启动前设 `DEEPWRITE_SUBAGENT_RELAY=0` 可关闭。

## 配置自己的团队

主智能体继续使用常规 API 模型。通过 DeepWrite 模型设置新增自定义 OpenAI Chat Completions 模型，只绑定给负责网页交付的子智能体：

| 字段 | 值 |
| --- | --- |
| baseUrl | `http://127.0.0.1:18960/v1` |
| modelId | `gemini-web-relay` |
| API Key | 与 `DEEPWRITE_SUBAGENT_RELAY_KEY` 一致，默认 `dw-local-relay` |
| thinking | off |

API Key 需通过真实 Electron 模型设置或 `models.save` IPC 保存，由 safeStorage 加密。不要手改磁盘 JSON，也不要把系统默认模型改成接力模型或覆盖已有模型。连接测试立即返回 OK，不产生 pending。

导入自己的团队和 DW 预设，给目标成员选择接力模型，并在作品中启用对应团队模式。按 `#成员名称` 点名；主智能体负责世界包和原生预设编译。

## 网页接单

Gemini 必须已经通过自己使用的 MCP 网关连接本机 `MCP.cmd`。本包不提供账号、隧道或远端网关配置，不绕过网页工具批准。

手动流程：

1. `list_subagent_relay_tasks({status:"active"})` 查看待办。
2. `claim_subagent_relay_task({})` 领单，保存 `taskId`、`claimToken`、`requiredFormat` 和完整 `webPrompt`。
3. 按 `webPrompt` 生成；`dw_preset_tags` 须保留成对的 `<推演>` 和 `<交付>` 标签。
4. `submit_subagent_relay_task({taskId,claimToken,content,final:true})` 回传，检查 accepted 和 completed。

自动流程：按发行包 `gemini-auto-relay/README.md` 进行首次设置，传自己的安装目录与专用 Gemini 对话 URL，然后加载生成的 Chrome 扩展并启动服务。源码及说明见 [伴随程序](../companions/gemini-auto-relay/README.md)。首次设置在本机生成新配对密钥和扩展标识；登录自启可选。

伴随服务只读发现任务；Gemini 自行调用现有 MCP 领单并提交。扩展只发送任务编号和通用指令，使用 DOM，不调用系统键盘、剪贴板或窗口激活。输入框有草稿、正在生成、弹窗或对话不符时等待。Chrome 必须运行且 Gemini 已登录；新对话工具批准仍由网页客户端管理。

## 限制与回退

桥只监听 `127.0.0.1`，默认端口 18960；自动服务默认端口 18961。接力队列在内存中，重启 DeepWrite 后需重新派发未完成任务。保留伴随程序的防重记录，避免重复发送。分段、租约、SSE 保活和错误行为见 [应用技术说明](../PERSONAL.md)。

真实网页闭环已验证主智能体派单、自动消息、网页领单回传和 DW 最终回复；公开伴随程序另加了可移植首次配置。该测试的作品、对话、任务编号及本机配置不发布。全屏游戏、重启登录、新对话永久授权以及公开首次配置后的完整网页闭环未实测。

回退前正常退出应用，恢复自己备份的程序与插件，保留用户数据。停止伴随服务并移除扩展即可恢复手动接单。保留上游 LICENSE、NOTICE、Apache 与 Electron/Chromium 声明，遵守原许可证。
