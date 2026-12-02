# 酒馆预设与 DW 宏兼容

此构建基于官方 1.9.5 个人定制版。设置中启用「DW 预设」，从「更多功能 → DW 预设 → 导入 JSON」导入酒馆 Chat Completion 预设或 Prompt Manager 导出。基础占位符转换为 DW 绑定，运行宏在每次调用时求值；简介和请求预览显示转换缺项与运行提示。

## 上下文映射

| 酒馆输入                                                                                                     | DW 实际来源                                                                |
| ------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------- |
| `{{char}}`、`{{charName}}`                                                                                   | 掌世者名称，不是故事角色名                                                 |
| `{{user}}`、`{{userName}}`                                                                                   | 共创者显示标签，不是用户姓名                                               |
| `{{description}}`、`{{personality}}`                                                                         | 世界包人物资料整段，属于近似适配                                           |
| `{{scenario}}`                                                                                               | 世界包世界状态                                                             |
| `{{input}}`                                                                                                  | 本次需求，与历史消息区分                                                   |
| `{{lastMessage}}`、`{{lastUserMessage}}`、`{{lastCharMessage}}`                                              | 正式子调用的父会话可见文字；不读取思考或工具参数；工作台缺历史时为空并提示 |
| `{{model}}`、`{{maxContextTokens}}`、`{{maxContext}}`                                                        | 正式调用实际选中模型及其上下文窗口；没有来源时为空并提示                   |
| `{{mesExamples}}`、`{{mesExamplesRaw}}`                                                                      | DW 掌世者对白；不等同于另行导入酒馆角色卡                                  |
| `{{chatId}}`、`{{charVersion}}`                                                                              | 父会话标识、DW 预设版本；试运行使用独立标识                                |
| `{{persona}}`、`{{summary}}`、`{{systemPrompt}}`、`{{authorsNote}}`、`{{original}}` 等                       | DW 当前没有独立的对应来源时展开为空，明确提示；不会用其他字段冒充          |
| `{{hasExtension::name}}`、`{{outlet::key}}`                                                                  | DW 不加载酒馆扩展或世界书 outlet；分别返回 false、空值并提示               |
| 原生 `{{dw.rules}}`、`{{dw.characters}}`、`{{dw.entries}}`、`{{dw.state}}`、`{{dw.previous}}`、`{{dw.task}}` | 对应六个世界包字段                                                         |

Prompt Manager 的 `charDescription`/`charPersonality`、`scenario`、`worldInfoBefore`/`worldInfoAfter`、`chatHistory` 插槽分别映射为人物、状态、条目、前文；重复来源合并。插槽不是 `{{history}}`、`{{worldInfo}}` 通用宏。`personaDescription`、`dialogueExamples` 插槽在导入时没有独立资料，仍明确忽略并记录。

## 已实现的运行宏

| 类别       | 支持内容                                                                                                   |
| ---------- | ---------------------------------------------------------------------------------------------------------- |
| 会话变量   | `setvar`、`getvar`、`addvar`、`incvar`、`decvar`、`hasvar`/`varexists`、`deletevar`/`flushvar`             |
| 全局变量   | 上述操作的 global 版本，以及 `globalvarexists`、`flushglobalvar`                                           |
| JSON 索引  | `setvarindex`/`setvarkey`、`getvarindex`/`getvarkey` 及 global 版本；数组与对象以 JSON 字符串存储          |
| 条件与嵌套 | `{{if condition}}…{{else}}…{{/if}}`、内联 IF、条件取反、嵌套参数、`.local`/`$global` 读取、scoped 变量赋值 |
| 随机       | `random`、稳定的 `pick`、`roll::NdM±k`；单参数旧式逗号列表和转义逗号                                       |
| 时间       | `date`、`time`、`weekday`、`isodate`、`isotime`、`datetimeformat`；UTC 偏移及旧式 `time_UTC+8`             |
| 格式       | `newline`、`space`、`trim`、`reverse`、`noop`、注释、花括号转义、scoped 去缩进、`#` 保留空白               |

按固定酒馆 release `82b64a45c34facbc98ff4b9f33c067d3ccab6a17` 的新宏引擎采用文本顺序求值，内层参数先求值，IF 只执行选中分支。`random`/`pick` 的候选参数会先求值。条件假值采用该源码的空串、false、off、0；不复刻旧引擎分组替换导致的副作用重排。

`pick` 按 DW 会话、当前文本和宏位置稳定选取，使用本地散列，不保证与酒馆 seedrandom 得到相同选项。日期格式支持常用 Moment 标记（年月日、时分秒、星期、时区、LT/LTS/L/LL/LLL/LLLL、方括号文字），日期及月份名称使用英文；其他格式明确报错，不声称完整 Moment 实现。

## 状态与预览

正式调用的会话变量按父会话隔离，全局变量按 DW 配置档案共享。Agent 在配置目录 `config/tavern-macros/state.json` 保存状态；由 Main 只向 Agent 提供配置目录，作品仍只由 Core 写入。读、求值、原子保存串行执行，完整编译成功才提交；并发调用不会丢失全局增量，重启后可恢复。损坏文件不会被空状态覆盖。

工作台请求预览和试运行各自使用独立状态，不修改正式会话变量。预览缺少真实会话历史、选中模型或持久变量时会提示。随机与时间宏每次编译重新求值，预览值可能与实际运行不同。同一快照、时刻和随机源下，Main 与 Renderer 使用相同规则。

世界资料、聊天文字和变量读回内容作为文字使用，不再次解析为宏。未知宏、无效语法和超限会阻止调用；不执行酒馆 slash 脚本、JavaScript、插件或外部命令。

## 兼容边界

这仍是有明确范围的 DW 适配，不是完整酒馆运行环境。宏过滤器、简写赋值/运算、扩展自定义宏未实现；依赖这些功能的预设会明确拒绝。深度注入与条件注入仍拒绝。非 system 消息仍转为带原角色标签的固定文本，不能保留独立消息角色。DW 世界包末尾消息与 `<推演>`、`<交付>` 输出边界继续生效。模型、采样、代理、密码和连接配置不复制。

文件上限 1 MiB；每段最多 20,000 个 JS 字符，完整 scoped 宏块不能跨段，超过单段上限则报错；固定内容预算 58,000，展开后上限 60,000，世界包上限 80,000。宏嵌套最多 32 层，每次文本求值最多 10,000 步，会话及全局变量合计最多 60,000 字符，状态文件最多 1 MiB。超限报错，不截断提示词或清空旧状态。

实现位于 `apps/desktop/src/extras/dw-preset/` 的宏引擎、上下文适配、导入与状态模块。`tools/personal-tavern-overlay.mjs` 将同一工厂接入真实 1.9.5 Core、编译器与 Agent。公开 TypeScript 参考仍为 1.9.2，普通源码构建不能替代该覆盖；沿用 `tools/personal-package.mjs` 重建。

本版本按用户于 2026-12-02 的明确授权发布至个人 fork 的 `tavern` 分支；完整包与验证材料见 [版本下载页](https://github.com/zxh1463114801-bot/deepwrite/releases/tag/personal-1.9.5-tavern-20261202.2)。不包含用户作品、会话、模型密钥或本机运行授权。
