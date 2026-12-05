# 子智能体中转与章节工具优化

适用于 1.9.5-personal.dw-mcp.20261205.2。改动限于本体和外控 MCP，不包括自动接单伴随程序或网页自动化。

## 接单与恢复

`claim_subagent_relay_task` 默认领取最早待处理任务，返回 `claimToken` 和 `leaseExpiresAt`。租约默认15分钟；有效的新分片及相同分片重试会刷新租约，错误或冲突请求不会刷新。长时间生成且尚无分片时，应在过期前调用 `renew_subagent_relay_lease({taskId, claimToken})`。续租不延长整个请求的等待上限。租约过期会回到待接单状态，旧令牌失效。重新领取会保留已接收分片。

建议每段正文不超过15000个UTF-16码元；硬上限仍为60000，每篇最多20段、400000码元。`contentChars` 表示**整篇总长度**，不是当前段长度；未知总长度时可以省略。`partIndex` 从0开始，非末段传 `final:false`。相同分片重复提交不会追加两次；不同内容重复同一序号会报冲突。全部分片已保存时，可用最后一段的原序号、原内容及 `final:true` 确认完成，仍校验整篇长度和标签。更早的分片不能确认完成；不支持空正文完成动作。

`get_subagent_relay_submission({taskId, claimToken})` 返回已接收序号、字数及下一段序号。标签或总长度校验失败后可以修正最后一段，不必重传已接受的分片。仅缺少交付闭合标签的自动修复默认关闭，可设置 `DEEPWRITE_SUBAGENT_RELAY_REPAIR_CLOSING_TAG=1`，同时必须提供正确的整篇长度。

用户数据目录的 `subagent-relay/journal.jsonl` 只存任务元数据及令牌哈希，`parts/` 保存已接受分片。正常退出和意外重启均把未结束任务记为 `interrupted`、原因 `restart`，下次启动通知一次，不会恢复旧的HTTP请求。用户取消、断连和超时仍记为 `cancelled`。主智能体需要重新派发未完成工作；旧任务的有效令牌仍可提交迟到正文，保存到 `orphans/`，返回 `accepted:false, savedAs`，不自动写进作品。没有领单令牌的已结束任务不能提交孤儿结果。

结束记录保留最多200条、24小时，查询或新任务结束时清理相关记录和文件。重启前已丢失的历史任务无法从此版本补回。

## Gem 与上下文

`export_member_gem({teamId, memberId, mode?})` 从团队当前预设编译静态规则。`export_gem_bundle({teamId, route:"controller"})` 生成主控指令。返回 `instructions`、`knowledge`、`staticHash` 和 `versionHash`。把指令和知识文件放入对应Gem；独立任务批次使用新对话。

领单传入已安装指令的 `staticHash`，完全匹配时才省略静态规则。不匹配返回完整提示和 `staticStale:true`。首次操作时用不带筛选的 `list_dw_presets` 对比目录 `versionHash`。目录包含预设和团队设置变化；变更后重新导出。

多轮关联需要同一静态指纹，以及与上一轮消息和回复逐条吻合的唯一历史。只有调用者同时传入正确 `continuesTaskId` 和 `staticHash` 才返回增量；指纹缺失或失配时，返回完整系统规则和历史。会话关联仅保存在当前进程，重启后回退到全量。

`get_agent_team_member` 支持 `sections:["准确标题"]`，只裁剪 `systemPrompt`，保留成员元数据。标题不存在或重复时明确拒绝。

## 章节聚合

`prepare_chapter_context({workId, chapterNo, opts?})` 的 `chapterNo` 是从1开始的叙事排序位置，或准确章卡ID。返回章卡、现有正文和附属文档、前章交接和末尾、人物档案及规则。`opts.maxCharacters` 默认60000，返回 `omitted` 和 `truncated` 说明预算截断；保留所有已读取文档的修订号。`opts.characterIds`、`ruleFileIds` 可补足自动名称匹配遗漏的引用。自动匹配不保证发现隐含人物、别名或全部世界规则。

可选 `presetMode` 同时编译预设，必要时指定 `teamId/memberId`。编译结果与文档内容共用预算，静态规则本身超预算时拒绝，不截断规则。

`commit_chapter` 参数：

```json
{
  "workId": "作品ID",
  "chapterNo": 1,
  "documents": {
    "body": "完整章节正文",
    "handoff": "完整交接",
    "characterState": "完整人物状态",
    "foreshadowing": "完整伏笔记录"
  },
  "baseRevisions": { "每个已提交文档ID": "读取时的revision" }
}
```

`body` 必填，其余文档可省略。写入前检查未保存编辑，Core在同一项目事务内检查各文档revision和内容SHA-256，再一起更新。任何冲突都整批不写入，返回 `applied:false, conflict:true` 和当前修订。此操作不替代连续性账本审核。

正文逐层剥离完整外围代码围栏、开头完整推演块和完整交付包装，支持包装顺序变化，保留正文内部代码块。未闭合或嵌套错误的开头推演块会拒绝写入。章节调用次数下降不代表已验证总体耗时减半；性能收益应按实际章节测量。

## 验证、启用与回滚

源补丁位于 `personal/external-control/`。对提取后的真实1.9.5应用树应用 `applyReadTools`，再运行对应Node测试、统一检查、隔离Electron冒烟和 `personal-package.mjs --verify`。

替换安装包前正常退出DeepWrite并保存工作。先保留旧 `app.asar`；新包生效后MCP应显示39个工具。回滚时正常退出应用，仅恢复旧 `app.asar` 和程序材料，不覆盖作品、模型、授权或用户数据目录。旧程序不会读取新日志，但这些日志可保留用于以后恢复。

环境变量：

| 变量 | 默认值 | 含义 |
| --- | --- | --- |
| `DEEPWRITE_SUBAGENT_RELAY_LEASE_MS` | 900000 | 领单租约时长 |
| `DEEPWRITE_SUBAGENT_RELAY_TIMEOUT_MS` | 3600000 | 整个请求的等待上限 |
| `DEEPWRITE_SUBAGENT_RELAY_TIMEOUT_MS_<memberId>` | 全局值 | 指定成员等待上限 |
| `DEEPWRITE_SUBAGENT_RELAY_REPAIR_CLOSING_TAG` | 关闭 | `1`启用受限闭合修复 |

中文token是按汉字约1 token、其他字符约4字符/token估算，不是服务端计费数据。
