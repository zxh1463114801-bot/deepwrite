# DeepWrite 1.9.2 个人定制版

这是 `zxh1463114801-bot` 维护的个人定制发行版，基于上游 `swjybky/deepwrite` 的 `v1.9.2`，分支为 `personal-custom`。

## 下载与启动

在本仓库 Releases 下载 `DeepWrite-1.9.2-personal.20261130-win-x64.zip`，完整解压后运行 **`Start-DeepWrite.cmd`**。完整包包含 Electron、定制应用和个人插件，无需另外安装 Node.js。

启动脚本会为这次启动指定随包插件宿主和插件目录。直接打开 `DeepWrite.exe` 会沿用原来的个人插件路径，不能保证加载随包插件。启动前请正常退出其他 DeepWrite 窗口；单实例机制可能将新窗口转交给已运行的版本。

设置和作品仍由 DeepWrite 保存在标准用户目录或用户选择的工作区。这个免安装包不把用户数据强制迁入解压目录。首次使用需自行配置模型和外部智能体授权。

## 相比上游 1.9.2，我修改了什么

对比基线是上游 `v1.9.2`；以下列的是本个人版在该版本之上的定制，不代表与上游后续版本的比较。

| 项目 | 上游 1.9.2 | 本个人定制版 |
| --- | --- | --- |
| 同作品双对话 | 工作台以当前单个对话为主 | 增加“对话一 / 对话二”并排显示，可同时查看创作内容；MCP 能识别并定向操作两个对话。 |
| 外部 MCP 并发 | 内置智能体运行时，整书级占用检查会阻止外部写入 | 解除普通写入的整书级阻塞，内置智能体与多个外部智能体可同时处理同一作品的不同文档、章卡或条目。 |
| 长篇结构工具 | 原版 25 个外部控制工具 | 增加 `get_long_structure`、`manage_long_structure`，支持分卷、剧情、章卡、事件、伏笔、人物和世界观的查询与批量管理；结合双对话扩展，随包 MCP 共 29 个工具。 |
| 大型历史会话 | 原版历史详情加载与界面刷新流程 | 增加 Worker 解码和按需物化，并调整会话刷新逻辑，改善大型历史打开、切换时的界面卡顿。 |
| 历史加载失败恢复 | 沿用原版历史入口 | 增加历史列表恢复插件：上次会话加载失败时恢复列表，保留原始会话，允许切换其他历史。 |
| 个人插件与写作计时 | 原版应用功能 | 增加随包个人插件宿主和插件开关；默认启用双对话、可调时长的写作番茄钟、历史列表恢复。 |
| 可选辅助插件 | 原版界面与历史管理 | 随包提供轻量专注模式、按时间预览并清理历史对话的插件，二者默认关闭，按需启用。 |
| 后台运行 | 按保活状态控制 Electron 后台节流 | 调整为关闭页面后台节流，改善窗口置于后台时长任务的连续运行。 |
| 私有设备同步 | 原版同步流程 | 保留个人设备自动同步定制，并优化同步清单读取；默认关闭，需要自行配置，仍有原有服务器兼容性限制。 |

**并发保护仍然保留：**同一文件的版本冲突与未保存草稿保护继续生效；整部作品或资料库删除、还原点回滚、全局团队变更和重启仍受运行状态保护。这里的并发能力针对不同文档，不代表允许互相覆盖同一文件。

默认启用 `dual-chat`、`writing-timer`、`history-list-recovery`，可在个人插件界面调整开关。私有同步代码保留原来的受限服务器形状，发行包不提供同步连接信息，不能保证兼容任意 WebDAV 服务。

## 外部 MCP

客户端支持启动 `.cmd` 时，可将完整路径 `MCP.cmd` 作为服务命令；需要可执行程序的客户端可以使用：

```json
{
  "command": "C:/path/to/DeepWrite/DeepWrite.exe",
  "args": ["C:/path/to/DeepWrite/personal/plugins/dual-chat/mcp.cjs"],
  "env": {
    "ELECTRON_RUN_AS_NODE": "1",
    "DEEPWRITE_DUAL_NATIVE_BRIDGE": "C:/path/to/DeepWrite/resources/app.asar/out/main/extras/external-control/bridge-entry.js"
  }
}
```

先通过 `Start-DeepWrite.cmd` 启动应用，然后在设置中开启外部智能体操作，并按应用提示批准实际客户端。授权文件不随包分发。

## 仓库中的源码与构建材料

仓库保留上游 1.9.2 的源码历史。当前个人定制主要通过编译后补丁和独立插件实现，尚未全部迁移回上游 TypeScript 源码；直接运行上游 `pnpm build` 不会产生这个定制版。

`personal/customizations.json.gz` 保存 14 个应用覆盖文件、个人插件源文件和原有补丁脚本。它是压缩的 UTF-8 JSON，每个文件包含路径、SHA256 和 Base64 内容；不是运行配置。`personal/manifest.json` 固定基线、应用、运行时和载荷哈希。

用 Node.js 24 或更高版本提取全部材料：

```powershell
node tools/personal-package.mjs --materials C:/build/personal-materials
```

其中 `patch-sources/apply.js` 是原始历史构建参考，依赖旧版和定制版解包树，不能单独重放。发布时采用完整覆盖层重建，不要求这些历史目录。

从上游 Windows 1.9.2 原版 `app.asar` 重建应用，使用仓库现有的 Electron Builder/ASAR 依赖：

```powershell
pnpm install --frozen-lockfile
node tools/personal-package.mjs --base-asar C:/original/resources/app.asar --out C:/build/rebuilt
```

该命令核对原版 SHA256，并验证重建后全部应用文件。ASAR 工具版本不同可能产生不同的容器哈希；需要相同容器字节时使用 `--asar-module` 指定 `@electron/asar` 4.3.4 的模块路径。正式发布使用与已部署应用相同的校验归档。

从经过校验的应用归档和上游原版运行时组装完整目录：

```powershell
node tools/personal-package.mjs --runtime C:/original/DeepWrite --app-asar C:/verified/app.asar --out C:/build/DeepWrite-Personal
node tools/personal-package.mjs --verify C:/build/DeepWrite-Personal
```

输出目录必须不存在。组装采用文件白名单，保留 Electron、Chromium、上游许可证与第三方声明。校验会拒绝多余文件、被改动的运行时、错误应用归档及意外插件状态。

## 验证与更新

现有并发补丁已通过 30 项入口、渲染器和描述测试、14 项实际存储并发回归、26 项隔离 Electron/MCP 检查及 29 工具协议检查。大型会话、私有同步等既有定制没有在本次发布中重新全面验收。

构建产物附 SHA256 清单。公开材料只包含程序、插件代码及合成验证的汇总，不含私人作品、聊天记录、模型密钥、同步密码、插件存储、运行授权或本机日志。

后续更新请从本仓库获取个人版。上游更新可能替换应用归档，从而覆盖个人定制。回退时关闭应用，恢复备份的程序目录；需要保留的数据由 DeepWrite 原有用户目录管理。

## 许可证与来源

原项目的 `LICENSE`、`NOTICE`、`LICENSES/Apache-2.0.txt` 和 Electron/Chromium 声明随包保留。上游材料和第三方组件继续受各自许可证约束；个人定制没有替换这些条款。
