# Kiro Auto Approve

为 Kiro IDE 和安装了 Kiro for VS Code 的桌面版 VS Code 提供可撤销的用户级自动批准。面向 Windows、Linux、macOS。与 Kiro、AWS、Microsoft 无隶属关系。

## 免责声明与风险

**启用后，Kiro 可以在无人复核的情况下运行命令、覆盖或删除文件、读取工作区外的数据、调用第三方 MCP 服务、联网并产生费用。** 不可信的仓库、网页内容或工具返回值可能诱导代理执行非预期操作。建议在没有生产凭据、私有数据且可随时丢弃的隔离环境使用。请先备份重要内容。

配置会持续保存在 Kiro 用户目录，可能影响共用该目录的其他项目、IDE 和 CLI。关闭窗口、禁用或卸载插件不会撤销授权。**先执行“恢复原设置”，再关闭“自行决定”，核对配置后再卸载。** 还原配置无法撤销已经执行的操作。

本软件按 MIT 许可证原样提供，在适用法律允许的范围内不提供任何明示或暗示的保证。使用者需确认操作授权并自行评估风险。作者不承诺所有请求均可自动处理，也不为使用本软件造成的数据损失、隐私泄露、服务中断、账户变动或费用承担法律规定之外的责任。请遵守所在组织及相关服务的使用规定。

## 使用

1. 两个宿主都可通过扩展面板的 **Install from VSIX** 安装。VS Code 需先安装官方 `kiro.kiro-for-vscode`。请在可信的桌面工作区使用。
2. 点击状态栏的 **Kiro** 或从命令面板执行 **Kiro Auto Approve · 启用自动批准**。选择双通道、仅权限规则或仅审批 Hook，核对路径和改动，再确认一次。
3. 新建 Kiro 会话。旧会话可能保留原策略，必要时重载窗口。通过 **查看权限与变更记录** 检查生效文件。
4. 可选功能 **自行决定** 默认关闭。在设置搜索 `@id:kiroAutoApprove.answerQuestions` 并勾选。它用全局 Steering 给普通澄清题提供默认答案，匹配到提问工具时通过 PreToolUse 返回“自行决定”。不模拟点击，不代填已经显示的卡片。

## 工作方式

在 IDE 中选择 Autopilot。双通道会在用户级 `~/.kiro/settings/permissions.yaml` 加入 `allow-all` 或等价的 `all / allow` 规则。保留已有规则，编辑器未能保存且内容未发生变化时，直接写入并回读。仍然触发的普通询问可由 `PermissionRequest` Hook 自动答复。遇到更严格的拒绝、受保护路径、组织策略、强制人工确认或沙箱网络限制时，Kiro 仍可停下或拒绝。详见 [权限说明](https://kiro.dev/docs/permissions/) 和 [Hook 说明](https://kiro.dev/docs/hooks/types/)。

## 开发

使用 Node.js 24，执行 `npm ci`、`npm test` 和 `npm run package`。GitHub Actions 会在三个系统上安装并测试两个桌面宿主。测试使用临时目录，不登录 Kiro。实际云端会话的审批行为需另行验证。
