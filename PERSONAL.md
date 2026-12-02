# DeepWrite 1.9.5 个人定制版

版本：**1.9.5-personal.tavern.20261202.2**，Windows x64，基于官方测试安装包 `DeepWrite-1.9.5-win-x64-test.exe`。

此构建含酒馆预设变量转换、条件与嵌套求值、会话及全局状态、随机和格式宏。直接使用现有「DW 预设 → 导入 JSON」，支持的酒馆宏会转换为按每次世界包取值的 DW 绑定；字段映射和兼容边界见 [TAVERN.md](TAVERN.md)。代码位于个人 fork 的 `tavern` 分支，完整包见[版本下载页](https://github.com/zxh1463114801-bot/deepwrite/releases/tag/personal-1.9.5-tavern-20261202.2)。

## 启动

完整解压 `DeepWrite-1.9.5-personal.tavern.20261202.2-win-x64.zip`，运行 **Start-DeepWrite.cmd**。完整包包含 Electron、应用、插件宿主和五个个人插件，无需另装 Node.js。启动前正常退出其他 DeepWrite 窗口，避免单实例机制转交给旧进程。

标准用户目录和用户自选作品目录继续由 DeepWrite 管理。完整包不包含私人作品、会话、模型密钥、同步凭据或外部智能体授权。默认启用 dual-chat、writing-timer、history-list-recovery；focus-mode 和 history-retention 按需开启。现有安装升级保留原插件开关与插件存储。

## 已迁移的定制

| 定制         | 1.9.5 行为                                                                                            |
| ------------ | ----------------------------------------------------------------------------------------------------- |
| 双对话       | 同作品并排对话一、对话二，历史和草稿独立，关闭时保存两侧，MCP 可指定侧别                              |
| 外部 MCP     | 保留 29 个工具，包括 get_long_structure、manage_long_structure、list_conversations、read_conversation |
| 文档并发     | 内置和多个外部智能体可处理不同文档；同文件旧修订、未保存草稿仍受保护                                  |
| 长篇结构     | 查询与批量修改分卷、剧情、章卡、事件、伏笔、人物和世界观，保留影响确认与回滚保护                      |
| 历史性能     | 大详情使用 Worker 解码，保留容量与取消保护，外部任务状态避免深监听                                    |
| 历史恢复     | 加载失败后恢复轻量历史列表，原始会话不删除                                                            |
| 个人插件     | 插件宿主、番茄钟、可选专注模式和历史清理                                                              |
| 后台与同步   | 关闭后台节流，保留默认关闭的个人设备同步及清单读取优化                                                |
| 酒馆预设兼容 | 预设 JSON 转换、变量绑定真实世界包、预览与执行使用相同展开规则                                        |

保留官方 1.9.5 历史格式的 dwPreset 和 proposalOutcomes 字段。整部作品或资料库删除、还原点回滚、全局团队变更和重启仍保留运行状态保护。

## MCP

支持批处理入口的客户端可直接运行完整路径 MCP.cmd。使用可执行入口时，将 DeepWrite.exe 作为 command，personal/plugins/dual-chat/mcp.cjs 作为参数，设置 ELECTRON_RUN_AS_NODE=1 与 DEEPWRITE_DUAL_NATIVE_BRIDGE=完整路径/resources/app.asar/out/main/extras/external-control/bridge-entry.js。先启动应用并按实际客户端批准授权。

## 重建

公开官方源码截至本次查询仍标记 1.9.2，因此不将该源码声称为 1.9.5。此次使用安装包内的真实 1.9.5 应用与运行时，逐项迁移个人 1.9.2 的编译后定制。直接 pnpm build 仍仅构建参考源码。

personal/customizations.json.gz 是压缩 UTF-8 JSON，含定制覆盖文件、插件与迁移参考；每项有路径、SHA-256 和 Base64 内容。personal/manifest.json 固定官方安装包、原版 ASAR、定制 ASAR、全部应用文件和运行时白名单的哈希。提取材料：

    node tools/personal-package.mjs --materials C:/build/personal-materials

从未修改的官方 1.9.5 app.asar 重建（输出目录必须不存在）：

    node tools/personal-package.mjs --base-asar C:/original/resources/app.asar --out C:/build/rebuilt --asar-module C:/dependencies/@electron/asar/lib/asar.js

本次使用 @electron/asar 4.3.4。不同 ASAR 工具版本可能生成不同容器字节，文件白名单和内容哈希仍须一致。组装与验证完整目录：

    node tools/personal-package.mjs --runtime C:/original/DeepWrite --app-asar C:/build/rebuilt/app.asar --out C:/build/DeepWrite-Personal
    node tools/personal-package.mjs --verify C:/build/DeepWrite-Personal

## 验证与边界

已验证实际插件 Node 回归、真实新版 Core 并发与修订保护、Worker 加载及新历史字段、全应用模块链接，以及隔离 Electron 的双侧并发、MCP 操作、草稿保存和关闭重开。准确计数和结果见 personal/manifest.json 的 verification 与交付目录验证报告。

私有同步依赖原有受限服务端形状；本次验证保留代码与默认关闭状态，没有连接真实同步端执行同步。酒馆预设另经两次真实模型生成验收，使用合成作品资料；详见[验收记录](https://github.com/zxh1463114801-bot/deepwrite/blob/tavern/test/2026-12-02-tavern-preset-e2e/README.md)。该结果不代表所有第三方模型供应商均已实测。公开包不携带本机账号或运行授权。

上游自动更新可能覆盖个人定制。后续更新继续使用个人版；回退时正常关闭应用，再恢复升级前备份的程序及插件代码。现有作品与用户配置不由回退脚本覆盖。

## 许可证

保留上游 LICENSE、NOTICE、LICENSES/Apache-2.0.txt 及 Electron/Chromium 第三方声明，遵守原有许可证。基础定制来自 personal-custom；酒馆兼容材料和完整包按用户此次授权发布于个人 fork 的 tavern 分支及对应预发布版本。
