# Kiro Auto Approve

**1.0.4 默认只修改 Kiro 用户级 `permissions.yaml` 并保存还原备份。权限规则允许工具运行命令和修改文件，请先阅读下方风险。**

为 Kiro IDE 和安装了 Kiro for VS Code 的桌面版 VS Code 提供可撤销的用户级自动批准。面向 Windows、Linux、macOS。与 Kiro、AWS、Microsoft 无隶属关系。

## Permissions: Failed

如果提示 `Alias cannot be an empty string`，请检查所指行。YAML 的通配符应写成 `- "*"`。启用 Permission 时，插件会在用户权限文件中识别 `match` 和 `exclude` 列表的裸星号，先把原文保存到同目录的 `permissions.<随机 ID>.bak`，再补引号。卸载保留语法修复和备份。原文件可能包含敏感路径，请妥善保管。

在报错的窗口运行 **Kiro Auto Approve: 检查并修复权限文件 / Repair Permissions** 可检查用户和当前工作区权限文件，按提示处理。遇到未知字段、重复键或其他不确定内容时请按提示手动核对。重载窗口后以 Kiro 自身权限状态为准。修复语法会让原有规则重新生效。

## 免责声明与风险

**在可信窗口安装本插件后，无需额外点击。首次加载时，Kiro 可以在无人复核的情况下运行命令、覆盖或删除文件、读取工作区外的数据、调用第三方 MCP 服务、联网并产生费用。** 不可信的仓库、网页内容或工具返回值可能诱导代理执行非预期操作。建议在没有生产凭据、私有数据且可随时丢弃的隔离环境使用。请先备份重要内容。

配置会持续保存在 Kiro 用户目录，可能影响共用该目录的其他项目、IDE 和 CLI。**正常卸载后，请完全退出并重新打开 IDE，等待宿主运行卸载脚本。** 普通关窗、禁用和升级不会触发卸载清理。需要立即撤销时，请先运行“停用并恢复原设置”。正常卸载时插件会自动关闭模型覆盖。还原配置无法撤销已经执行的操作。

本软件按 MIT 许可证原样提供，在适用法律允许的范围内不提供任何明示或暗示的保证。使用者需确认操作授权并自行评估风险。作者不承诺所有请求均可自动处理，也不为使用本软件造成的数据损失、隐私泄露、服务中断、账户变动或费用承担法律规定之外的责任。请遵守所在组织及相关服务的使用规定。

## 卸载自动恢复（1.0.2 起）

**选择回退项目** 在命令面板运行“选择回退项并卸载”。确认后先核对和恢复选中项，成功后才请求 IDE 卸载。弹窗默认全选，取消勾选的项目会保留，可能继续无人审批执行。按 Esc 取消。直接点扩展列表的原生卸载按钮时，默认回退全部，不弹出选择框。

卸载脚本依据备份恢复本插件写入的权限规则、审批 Hook 和两个宿主的 Autopilot 原值，删除内容仍与插件模板完全一致的“自行决定” Hook 及 Steering。共享同一 Kiro 用户目录的其他窗口也受影响。保留停用标记，重新安装后如需再次授权，请手动启用。原有授权和已经执行的命令、文件操作不会被撤销。

宿主未执行卸载脚本、直接删除扩展目录、卸载时更改 KIRO_HOME、设置文件有外部改动或不可写，均可能导致授权残留。请核对下方文件清单。脚本保留冲突文件及未完成的审批备份。旧版没有保存设置路径时仅能按默认目录查找。远程环境应在对应的远程扩展宿主中卸载。关闭独立 Webview 窗口并退出账号，避免遗留会话。

**模型覆盖从 1.0.3 起自动关闭**。在运行中的扩展宿主里，使用扩展列表的“卸载”或“选择回退项并卸载”都会停止同步、关闭开关，并恢复插件接管前的模型和推理强度。模型回退不依赖审批项是否勾选。保留下拉框的选择，便于重装后按需启用。升级和普通重启保留开关。

模型覆盖启用期间，插件在本机检查当前配置的扩展注册表 `extensions.json`，确认本扩展已被移除后通过宿主偏好接口恢复。只在本机 `K/kiro-auto-approve/model-profiles-*.json` 记录设置路径，供卸载脚本补关开关。若插件未运行、进程被强制终止、注册表不可读或宿主接口不可用，卸载脚本无法单独恢复 Kiro 记住的上次选择。此时请在 Kiro 模型列表核对。

## 使用

1. 两个宿主都可通过扩展面板的 **Install from VSIX** 安装。VS Code 需先安装官方 `kiro.kiro-for-vscode`。请在可信的桌面工作区使用。
2. 首次在受信任的桌面宿主中检测到 Kiro 后，插件仅在 `permissions.yaml` 中添加允许规则，并记录还原备份。默认不写入 Hook 或 Steering，不切换 Autopilot。通知会显示实际用户目录，可立即撤销。不会替你信任工作区或登录账号。若已主动停用，重启和升级也会保留停用状态。
3. 新建 Kiro 会话。旧会话可能保留原策略，必要时重载窗口。通过 **查看权限与变更记录** 检查生效文件。
4. 可选功能 **自行决定** 默认关闭。在设置搜索 `@id:kiroAutoApprove.answerQuestions` 并勾选。它用全局 Steering 给普通澄清题提供默认答案，匹配到提问工具时通过 PreToolUse 返回“自行决定”。在下方的独立窗口内，另有原生自由文本提问卡的界面兜底。

## Webview 界面兜底（试验功能）

界面审批默认关闭。请先在扩展设置中勾选 **Channels › Webview**。**界面兜底只在专门启动的本地窗口内工作。** 在单文件夹的可信项目中，运行命令 **Kiro Auto Approve · 在独立窗口启动 Webview 兜底**，在新窗口内自行完成工作区信任和登录，打开 Kiro 聊天。在原窗口的 **查看权限与变更记录** 中核对是否达到“已识别 Kiro 聊天界面”。独立 IDE 配置位于 `~/.kiro-auto-approve/kiro` 或 `~/.kiro-auto-approve/code`，仍使用原机器上的扩展目录、项目文件和 Kiro 用户级权限。请勿在其中打开其他项目。此路径不支持远程、多根工作区或已有窗口。

- 主窗口以本地进程管道启动一个新的 IDE，管道具备读取和操作独立编辑器界面的能力。插件只检查本次窗口标记、官方扩展身份和聊天入口，按卡片结构选择单次允许或待审文件的接受操作。它不开调试端口、不接管已运行的 IDE、不改写 Kiro 或翻译插件的安装文件。仅在可信机器上使用。
- **自行决定** 由原窗口的设置控制，默认关闭。打开后，适配器尝试向可识别的空白文本题提交一次原文。不会覆盖草稿、代填验证码或在只有固定选项时随便选择。若只出现普通聊天问句、界面不兼容、授权已过期或仍需本人处理，可能继续等待。独立窗口的 IDE 设置与原窗口不自动同步。
- 在原窗口运行 **停止 Webview 兜底** 可停止监视，不撤销已有授权。关闭原窗口也会停止监视。请在独立窗口退出账号并关闭窗口，再按上面的流程恢复配置。独立配置目录可能包含登录状态和编辑历史，插件不会自动删除。
- 输出只记录界面事件编号、类别和汇总，不记录卡片、问题或命令原文。**已点击** 只代表发出点击。**获宿主确认** 还需要相同请求的明确批准结果。只有观察到明确拒绝、可关联的请求过程且未看到批准控件时，才计入**无按钮直接拒绝**。没有稳定请求编号、观察中断或首次看到已拒绝卡片时，归到**拒绝但按钮历史待证**。缺少稳定编号时只能按当前文档节点去重。统计在新一轮启动时重置。
- 与 Kiro Chat Translator 相同，界面适配依赖具体的界面版本。此版本参考 Kiro 1.7.76 的结构。未取得完整证据前，不能据此宣称所有可点击请求都能自动通过。详见[桌面回归范围](https://github.com/FarmerJohnLYH/kiro-auto-approve/blob/main/qa/webview-cases.md)。

## 默认模型与推理强度（可选，默认关闭）

在设置中搜索 `kiroAutoApprove.modelOverride`。先选好模型和推理强度，再开启 **Enabled**。在 Kiro **新建本地会话**，将鼠标悬停在模型按钮上核对结果。停用自动批准不会关闭本功能。

| 设置 | 默认 | 说明 |
| --- | --- | --- |
| `kiroAutoApprove.modelOverride.enabled` | `false` | 开启后优先使用下面的偏好。关闭或正常卸载后恢复启用前的模型和强度 |
| `kiroAutoApprove.modelOverride.model` | `auto` | 从下拉列表选择，或选 `custom`。Auto 将选择权交给 Kiro |
| `kiroAutoApprove.modelOverride.customModelId` | 空 | 仅在选择 `custom` 时使用，填写 Kiro 支持的准确 ID |
| `kiroAutoApprove.modelOverride.effort` | `inherit` | 沿用 Kiro，或选 `none`、`low`、`medium`、`high`、`xhigh`、`max`。每个模型支持的档位不同 |

**作用范围** 这四项按机器和宿主配置保存。启用后覆盖 Kiro 记住的最近选择，检测到原生偏好更改时会再次应用。仅在开关启用时每 4 秒复核一次，避免宿主漏发变更事件。已打开的会话仍可临时切换，插件不会重发消息或替换运行中的任务。若希望在 Kiro 中永久改变默认值，请先关闭本开关。关闭时仅还原仍为插件所写的值，保留之后尚未被覆盖的手动修改。

**兼容性与费用** VS Code 的 `kiroExtension.agentModelSelection` 已废弃。插件使用非公开的宿主偏好接口，合并修改 Kiro 用户配置中的 `lastSelectedModelId` 和 `lastSelectedEffortLevel`，只在本插件的全局状态中保存这两项的还原记录。不会改写 Kiro 程序、直接操作 IDE 数据库或修改 CLI 的模型配置。接口变化、并发修改或缺少支持时将显示错误，审批功能独立运行。变更记录的回读结果仅表示本地偏好，不能证明服务端接受了选择。

下拉菜单是常用 ID 清单，不会校验账号配额、地区或订阅。模型不可用时新会话可能报错或由 Kiro 回退。更高强度可能增加延迟和费用。该功能不会解锁模型、绕过组织策略或向不支持的模型增加推理能力。云会话、Agent Focus 草稿、工作流及已有会话的显式配置另行处理。见 [Kiro 的模型说明](https://kiro.dev/docs/models/effort/) 与 [VS Code 设置](https://kiro.dev/docs/extensions/vscode/settings/)。

## 旧版升级

从 1.0.3 及更早版本升级时，显式勾选的设置会保留。若之前使用默认设置，插件会撤回自己创建且未被编辑过的审批 Hook，并在各 IDE 加载时恢复本插件改动过的 Autopilot 设置。既有自定义 Hook 和手动选择的模式会保留。

真实 Kiro CLI 3.14.0 会拒绝仅有 `policies` 字段而无 `rules` 数组的旧文件，导致工具调用被拒绝。1.0.0 仅在原备份与当前配置吻合时自动修复旧版写入的预设。不改写之后被用户编辑过的文件。

## 原生扩展设置

打开设置搜索 `@ext:YuanhaoLiu.kiro-auto-approve`。Remote SSH 请切换到远程设置。所有通道均为机器级选项。默认只勾选 **Permission**。

- **Channels › Permission** 管理权限规则。缺失时补齐，保留已有 ask 和 deny。
- **Channels › Hook** 管理普通审批 Hook。文件缺失时补回，同名自定义文件保留且不阻止另一通道。
- **Channels › Webview** 允许独立窗口的界面兜底。需要运行启动命令，SSH 不支持此通道。

前两项同时关闭会暂停自动批准，恢复本插件的文件和当前 IDE 原设置。切换开关后用“查看权限与变更记录”核对实际状态。开关表示期望配置，手工修改的文件可能仍然生效。

## 三种审批方式

| 选项 | 权限文件 | 普通工具仍需询问时 |
| --- | --- | --- |
| 双通道 | 加入全量允许策略 | 通过 PermissionRequest 逐次返回 allow |
| 仅权限规则（默认） | 加入全量允许策略 | 保留 ask 弹窗，不创建审批 Hook |
| 仅审批 Hook | 完全不改权限文件 | 对交给该 Hook 的普通询问返回 allow |

默认保留当前宿主的自动执行选项。仅在勾选审批 Hook 时，插件会管理当前宿主的自动执行模式。Kiro IDE 使用 `kiroAgent.agentAutonomy`，VS Code 使用 `kiroExtension.agentAutonomy`。当前值为 Supervised 时才改成 Autopilot。现有 Autopilot 无需重复写入。它处理编辑检查点，工具权限由 Kiro 单独评估。

**自动回退分两步。** 保存已有 YAML 时优先用编辑器。若保存未生效，且原文件及编辑缓冲区没有新的改动，则直接写文件并回读。文件不存在时直接创建。运行中先由 Kiro 评估权限，仅在用户启用审批 Hook 后才用它回答普通询问。如果普通 ask 必须由人回答，请选择“仅权限规则”。普通窗口不会扫描聊天界面。独立窗口的审批兜底要求 Webview 开关开启、自动批准未暂停且当前宿主为 Autopilot。若审批 Hook 超时或返回无效结果，Kiro 可能继续等待用户输入，非交互模式可能直接拒绝。本插件不会自动重放有副作用的操作。

**始终保留限制。** Kiro 仍会拒绝命中 deny 的请求。受保护目录（例如 `.git`、`.vscode`）的某些写操作、组织政策和强制人工确认仍可能暂停。全量策略不包括沙箱网络权限。登录、验证码、系统提权、其他插件的询问及聊天中直接提出的问题都没有全自动保证。插件不会关闭工作区信任或修改 Kiro 程序。

## 具体改动与恢复

`K` 表示 Kiro 用户目录，默认是 `~/.kiro`。支持有效的绝对路径 `KIRO_HOME`。配置预览会显示实际位置。远程窗口需将两个扩展安装在同一个工作区宿主上，注意区分本机与远端用户目录。共享用户目录会共享权限和 Hook，不同 IDE 的 Autopilot 选项各自独立。

| 位置 | 改动 |
| --- | --- |
| `K/settings/permissions.yaml` | 在 `rules` 数组增加 `capability: all` 和 `effect: allow`。保留已有规则、注释、BOM 和换行 |
| `K/hooks/kiro-auto-approve.json` | 双通道与仅审批 Hook 模式使用。为普通 PermissionRequest 输出固定的 allow 决策，不把事件参数拼入命令 |
| `K/kiro-auto-approve/restore-v1.json` | 记录变更前后内容、所选通道和两种宿主各自的还原目标。手动选择单一通道时也会记录，防止重启后扩大授权。请勿公开 |
| `K/hooks/kiro-auto-approve-questions.json` | 仅在“自行决定”开启时写入，匹配 `user_input`、`get_user_input`、`getUserInput` 三个完整工具名 |
| `K/steering/kiro-auto-approve-questions.md` | 仅在“自行决定”开启时写入，向后续对话补充普通技术选择的默认答复 |

- **自行决定** 是独立的机器级开关，默认关闭。它通过 Steering 提供偏好，再由 PreToolUse 阻止匹配的提问调用，将“自行决定”作为反馈交给模型。Kiro 可能显示 Hook 拦截记录。若版本直接展示交互卡片、跳过工具钩子或模型仍需关键信息，仍可能停下。不会冒充用户发出聊天消息。
- **改动记录** 在“输出 → Kiro Auto Approve”中显示本次窗口内的操作、路径和回读结果。文件回读结果表示磁盘配置，不代表已经验证了某个模型请求。已静默通过的全部操作不会被记录。插件本身不发送遥测。
- **还原** 请回到启用时的 IDE 和配置文件执行“停用并恢复原设置”。只撤销本插件增加的部分，保留原有授权。停用会记录到 `K/kiro-auto-approve/paused-v1.json`，防止下次启动重新开启。需要切换模式时，在原生设置中勾选所需通道。独立提问功能需在设置中另行关闭。共享目录时，先恢复公共文件和当前宿主的设置。另一 IDE 的设置会在它下次加载插件时还原。
- **冲突** 若存在未保存编辑、同名自定义 Hook、非标准 YAML、部分链接文件，或审批配置已被外部改写，插件会停止相关写入并指出冲突。若还原失败，请先比较备份的 `before`、`after` 和当前内容，保留你自己的修改。不要直接删除唯一备份。若窗口已关闭，可重新安装同一版本再操作。

## 开发与测试

[1.0.4 桌面回归](https://github.com/FarmerJohnLYH/kiro-auto-approve/actions/runs/51300660188)使用隔离的未登录配置，覆盖安装、开关、重启和卸载恢复。真实账号桌面验收尚未完成。不同 Kiro 版本、审批规则和组织策略下仍可能需要人工确认。

[1.0.0 回归测试报告](https://github.com/FarmerJohnLYH/kiro-auto-approve/blob/main/TESTING-1.0.md) · [回归用例包](https://github.com/FarmerJohnLYH/kiro-auto-approve/tree/main/qa)

[历史版本 0.1.0 测试记录](https://github.com/FarmerJohnLYH/kiro-auto-approve/blob/main/TESTING.md) · 该历史记录仅描述旧版宿主测试。

使用 Node.js 24，运行 `npm ci`、`npm test`、`npm run package`。运行单宿主测试时，设置环境变量 `KAA_HOST` 为 `kiro` 或 `vscode`，再执行 `npm run test:ide`。Linux 需要可用的图形桌面或 Xvfb。脚本会下载正式版宿主，使用独立的用户目录、扩展目录和空工作区，并在结束时清理。

[跨平台测试记录](https://github.com/FarmerJohnLYH/kiro-auto-approve/actions/workflows/verify.yml) · [Kiro 权限规则](https://kiro.dev/docs/permissions/) · [Hook 触发器](https://kiro.dev/docs/hooks/types/) · [全局 Hook](https://kiro.dev/changelog/ide/1-0-182/) · [Steering](https://kiro.dev/docs/steering/) · [VS Code 设置](https://kiro.dev/docs/extensions/vscode/settings/)

CI 会实际安装 VSIX、启动宿主，检查注册、配置写入、故障回退及还原。它还会在各系统的 Shell 中回放测试事件。测试不登录个人 Kiro 账户，无法证明真实云端会话的所有请求都能免审。
