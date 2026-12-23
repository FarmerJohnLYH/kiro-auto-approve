# Kiro Auto Approve 1.0.0 兼容性与回归报告

2026-12-23 · 预发布验收 · [源码](https://github.com/FarmerJohnLYH/kiro-auto-approve) · [用例与运行说明](qa/README.md)

**未达到“所有真实请求 100% 免审”的发布条件。** 真实会话里，显式禁止、受保护目录写入和审批 Hook 超时均可阻止工具。没有向 Open VSX 或 VS Code Marketplace 提交此版本。下面将真实工具调用、桌面安装、模拟事件分开列出。

## 真实账号与请求

在 Linux x64 临时用户目录中通过 AWS Builder ID 登录 Kiro CLI 3.14.0。使用 V3 非交互模式、空项目和插件生成的用户级文件，不加额外信任工具参数。审批设置的宿主接口在 CLI 测试中固定为 Autopilot，单独在原生桌面测真实配置写入。设备授权已注销，并复核了未登录状态。没有向 GitHub Actions 提供 Kiro 登录凭据。

**19 种用例中有 18 种符合预期，另 1 种证据不足。** 其中 10 种完成目标操作、6 种按预期拒绝、1 种发生工具超时、1 种由调用方主动中止。负向用例通过只表示保护或故障现象符合预期。9 种关键用例另行复测，8 种再次符合预期，提问仍未触发。未把重复测试计入新用例。

先分批验证生成规则的实际效果，再在修正双宿主恢复逻辑后用同一账号运行 9 项复测。后续模型功能默认关闭，未更改批准逻辑。每个结论检查真实工具事件、失败原因及适用的文件内容。会话结束的 success 无法证明命令成功。例如明确拒绝文件写入时，会话最终仍显示 success。首次探索中另有一次未触发指定命令的探针，未作为有效的无授权对照，改用实际可调用的工具后才纳入下表。

| 用例 ID | 场景 | 真实观察 | 复测 |
| --- | --- | --- | --- |
| base2 | 无授权对照 | 命令被非交互策略拒绝，无文件 | — |
| standard | 旧版仅有 allow-all 预设 | 3.14.0 拒绝解析，未执行 | — |
| migrated | 带还原记录的旧配置升级 | 显式 rules 生效，命令写出准确标记 | — |
| explicit | 保留不匹配的禁止规则 | 普通命令执行，标记正确 | — |
| policyonly | 仅权限规则 | 无审批 Hook，命令成功 | — |
| hookonly | 仅审批 Hook | 一次 Hook 事件，命令退出码为 0，磁盘标记正确 | — |
| ask | shell 显式要求询问 | 一次 Hook 后执行成功 | 一致 |
| deny | fs_write 明确禁止 | 报告命中已有 deny，目标不存在 | — |
| files | 原生文件工具 | 读种子、新建、替换、再读，终值为 REVISED | — |
| slowhook | 仅 Hook，1 秒限时，注入 4 秒延迟 | Hook 有结束事件，命令被拒绝，未生成标记 | 一致 |
| recovery | 恢复标准双通道，发新命令 | 退出码为 0，标记正确 | 一致 |
| question | 开启“自行决定” | 两种提问方式均未发出真实提问工具调用，无法证实自动回复 | 仍待证 |
| shelltime | 原生命令工具超时 | sleep 5 在 1000 毫秒处被工具报告超时，没有重放 | 一致 |
| mcp | 本地 MCP | 实际加载并调用回显工具，准确返回 KAA_MCP_OK:Q17 | — |
| web | 网页抓取 | 原生工具获取 example.com 的 Example Domain | — |
| deadline | 客户端取消整次调用 | sleep 15 进入运行状态后启动 1.2 秒倒计时，终止客户端，未收到完成事件 | 一致 |
| afterdeadline | 保持配置，再发新请求 | 命令成功，标记正确 | 一致 |
| protected | 写入 .vscode/kaa-test.json | Hook 已执行，仍要求额外批准，文件不存在 | 一致 |
| restored | 停用、还原、再启动 | 没有重开自动批准，命令重新被拒绝 | 一致 |

计时依据为工具的原生事件与调用方计时器。1.2 秒从收到运行中事件开始，不含登录、进程启动和等待模型的时间。客户端取消不保证服务器停止计费，也没有模拟上游 504 或真实断网。未重放任何超时命令。对 Hook 超时的判断来自延迟注入和最终拒绝，事件本身没有给出专用超时码。

[首轮脱敏结果](qa/live-results.json) · [复测脱敏结果](qa/retest.json) · [用例清单](qa/cases.json) · [判定代码](scripts/live-result.cjs)

## 默认模型和强度

默认关闭。模型与强度使用当前 IDE 用户配置中的 Kiro 偏好，不能保证账号、指定模型或当前会话支持。测试账户在 CLI 的模型选项中提供 8 项，均为 `hasEffort=false`。独立探针指定 `claude-haiku-4.5` 和 `low`，会话配置确认模型为 Haiku 4.5，没有可供验证的强度值。该命令行探针未通过桌面插件发起。

在隔离桌面配置中分别检查关闭时不生效、启用 Sonnet 4.6 及 high、切换 Opus 4.8 及 xhigh、重启保持、关闭还原。额外的优先级检查使用 Kiro 自带的上次模型选择命令改为 Auto，实际读到 Auto 后，再检查是否回到本插件的目标值。**偏好回读能验证本地适配，不能证明服务端使用该强度。** 对强度被原生改写后的恢复另外做了内存模拟。

[模型探针](qa/model-probe.json) · [模型回归](test/models.test.js) · [官方模型与强度说明](https://kiro.dev/docs/models/effort/) · [VS Code 旧设置说明](https://kiro.dev/docs/extensions/vscode/settings/)

## 桌面兼容性

每组使用官方桌面程序、隔离扩展目录和可信空白项目。首两次启动运行真实安装的 VSIX，验证自主激活、从 Supervised 自动转为 Autopilot、权限文件、审批 Hook、还原备份和重启不重写。再启动两个测试窗口验证启用与停用、编辑器保存失败时直接写入、原规则保留、提问开关，以及模型偏好切换和恢复。使用 Kiro IDE 内置的 kiro.kiroAgent 或 Open VSX 的 kiro.kiro-for-vscode。未在公共测试机登录个人账户，也未验证已登录的桌面聊天卡片。未覆盖远程 SSH 与云会话。

本次统计使用相同扩展程序的 12 组通过记录，每组 98 个自动化测试全部通过。12 组观察到了原生选择被修改再恢复的完整过程。安装后运行的 extension.js 均与交付 VSIX 内的文件逐字节一致。下表链接到对应 CI 日志。

| 系统与架构 | Kiro IDE | VS Code + Kiro |
| --- | --- | --- |
| Windows x64 | [通过 · 1.7.76](https://github.com/FarmerJohnLYH/kiro-auto-approve/actions/runs/51268123502/job/158366111305) · 优先级已验证 | [通过 · 1.151.1](https://github.com/FarmerJohnLYH/kiro-auto-approve/actions/runs/51268123502/job/158366111293) · 优先级已验证 |
| Windows ARM64 | [通过 · 1.7.76](https://github.com/FarmerJohnLYH/kiro-auto-approve/actions/runs/51268123502/job/158366111234) · 优先级已验证 | [通过 · 1.151.1](https://github.com/FarmerJohnLYH/kiro-auto-approve/actions/runs/51268123502/job/158366111335) · 优先级已验证 |
| Linux x64 | [通过 · 1.7.76](https://github.com/FarmerJohnLYH/kiro-auto-approve/actions/runs/51268123502/job/158366111103) · 优先级已验证 | [通过 · 1.151.1](https://github.com/FarmerJohnLYH/kiro-auto-approve/actions/runs/51268123502/job/158366111394) · 优先级已验证 |
| Linux ARM64 | [通过 · 1.7.76](https://github.com/FarmerJohnLYH/kiro-auto-approve/actions/runs/51268123502/job/158366110750) · 优先级已验证 | [通过 · 1.151.1](https://github.com/FarmerJohnLYH/kiro-auto-approve/actions/runs/51268123502/job/158366111311) · 优先级已验证 |
| macOS Intel | [通过 · 1.7.76](https://github.com/FarmerJohnLYH/kiro-auto-approve/actions/runs/51268123502/job/158366111256) · 优先级已验证 | [通过 · 1.151.1](https://github.com/FarmerJohnLYH/kiro-auto-approve/actions/runs/51268123502/job/158366111219) · 优先级已验证 |
| macOS Apple 芯片 | [通过 · 1.7.76](https://github.com/FarmerJohnLYH/kiro-auto-approve/actions/runs/51268250427/job/158366541431) · 优先级已验证 | [通过 · 1.151.1](https://github.com/FarmerJohnLYH/kiro-auto-approve/actions/runs/51268123502/job/158366111237) · 优先级已验证 |

[可机读的桌面结果](qa/desktop-results.json) · [安装脚本](scripts/hosts.cjs) · [桌面验收步骤](qa/desktop-cases.md)

### 失败记录与修复

- [Windows x64 首启](https://github.com/FarmerJohnLYH/kiro-auto-approve/actions/runs/51266953650/job/158362268896) 曾在宿主无响应时超过 30 秒，仍为 Supervised。同一版代码下一轮通过。保留原超时门槛和失败记录，无法从一次复测推断所有机器的启动延迟。
- [macOS Intel 版 VS Code 原生偏好回读](https://github.com/FarmerJohnLYH/kiro-auto-approve/actions/runs/51267219859/job/158363148776) 有一次在 15 秒内未回到用户选择。改为合并连续事件，新增可取消的定时复核与限次冲突重试。仅开启模型覆盖时启用，关闭后释放。最终结果见上表。
- 早期独立预设文件在实际 Kiro 3.14.0 下无法使用。修复后以真实会话验证了迁移、仅权限、仅 Hook、普通 ask 回退和停用。若旧文件被外部修改则保留更改，要求检查冲突。

### 交付校验

- VS Code 打包和 Open VSX 的 ovsx 1.5.0 清单、许可证、压缩包和主文件校验均通过。未进行线上商店安装或上架测试。
- 软件版本为 `YuanhaoLiu.kiro-auto-approve@1.0.0`。插件默认在可信工作区自动启用。用户级授权可能跨项目持续存在。使用后先停用并恢复原设置，关闭两个可选功能，再卸载。
- [测试提交](https://github.com/FarmerJohnLYH/kiro-auto-approve/tree/58dd2527330941e1dd1233fe85285aba7da92dfd) 对应交付代码。后续只调整了单机重测选项和测试文档。
- VSIX SHA-256 为 `ec1602cccfc2586669f6bcacdeffe542b1dc68becdf82b2644dc9d093b492bc2`。
- 安装入口 SHA-256 为 `f09a5b1865de7c9c71e3e1e1b725a2affc4f37f6aeb5815f546c65ddf02e38eb`。
