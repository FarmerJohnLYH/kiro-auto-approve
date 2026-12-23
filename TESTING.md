# Kiro Auto Approve 0.1.0 兼容性与回归报告

2026-12-23 · 桌面版 · 用户级权限

## 验证范围

本报告把“安装包能否使用”“是否正确改变配置”“脚本收到请求后如何响应”和“在线对话能否全程无人值守”分开记录。前三项可离线验证。最后一项还取决于 Kiro 实际发出的事件、组织策略和模型行为。

- 编译与回归使用 Node.js 24。测试时没有向公共 CI 提供 Kiro 登录会话、用户项目或个人凭据。
- Kiro IDE 1.7.76 内置 `kiro.kiroAgent` 1.1.1565，VS Code 1.151.1 另装 Open VSX 的 `kiro.kiro-for-vscode` 1.7.76。
- 安装测试使用 VSIX 本身，验证实际安装路径、版本、激活、四条命令和默认状态。第二次启动改用隔离的测试配置，运行同一份扩展代码，直接调用配置操作，跳过首次启用时的人工确认弹窗。
- 每组都使用单独的 IDE 用户目录、扩展目录和空项目。每项“通过”仅代表下面列明的断言。

## 桌面宿主

**12 组通过。** 表格汇总不同轮次中已完成的成功任务，每组 47 项回归通过、0 项跳过，并通过真实宿主内的 10 项配置检查。每格链接到对应的 GitHub Actions 记录。多轮测试间调整了使用说明、测试矩阵及测试机的临时目录管理。逐个解包这 12 个成功任务的 VSIX 后，确认它们的扩展代码与本次交付的文件逐字节一致。

| 宿主系统 | Kiro IDE 1.7.76 | VS Code 1.151.1 + Kiro 1.7.76 |
| --- | --- | --- |
| Windows x64 | [通过](https://github.com/FarmerJohnLYH/kiro-auto-approve/actions/runs/51260956099/job/158342692593) · windows-latest | [通过](https://github.com/FarmerJohnLYH/kiro-auto-approve/actions/runs/51260956099/job/158342692381) · windows-latest |
| Windows ARM64 | [通过](https://github.com/FarmerJohnLYH/kiro-auto-approve/actions/runs/51261382543/job/158344103742) · windows-11-arm | [通过](https://github.com/FarmerJohnLYH/kiro-auto-approve/actions/runs/51260956099/job/158342692407) · windows-11-arm |
| macOS Intel | [通过](https://github.com/FarmerJohnLYH/kiro-auto-approve/actions/runs/51260956099/job/158342692181) · macos-15-intel | [通过](https://github.com/FarmerJohnLYH/kiro-auto-approve/actions/runs/51260956099/job/158342692588) · macos-15-intel |
| macOS Apple 芯片 | [通过](https://github.com/FarmerJohnLYH/kiro-auto-approve/actions/runs/51260196893/job/158340213604) · macos-latest | [通过](https://github.com/FarmerJohnLYH/kiro-auto-approve/actions/runs/51260956099/job/158342692369) · macos-15 |
| Linux ARM64 | [通过](https://github.com/FarmerJohnLYH/kiro-auto-approve/actions/runs/51260956099/job/158342692377) · ubuntu-24.04-arm | [通过](https://github.com/FarmerJohnLYH/kiro-auto-approve/actions/runs/51260956099/job/158342692483) · ubuntu-24.04-arm |
| Linux x64 | [通过](https://github.com/FarmerJohnLYH/kiro-auto-approve/actions/runs/51260956099/job/158342692437) · ubuntu-latest | [通过](https://github.com/FarmerJohnLYH/kiro-auto-approve/actions/runs/51260956099/job/158342691894) · ubuntu-latest |

使用 [CI 测试脚本](scripts/hosts.cjs)、[安装包检查](test/installed.cjs) 和 [真实宿主内的配置测试](test/ide.cjs)。运行日志中的 `installed.cjs` 和 `ide.cjs` 分别记录两次启动的结果。每个成功任务提供 `host-result.json` 和 VSIX。原始记录另见 [汇总数据](docs/host-results.json)。

### 每个宿主的 10 项配置检查

| 场景 | 验收结果要求 |
| --- | --- |
| 双通道启用 | 将初始 Supervised 调整成 Autopilot，写入等价的 all / allow 规则，安装 PermissionRequest |
| 保留限制 | 原有 shell deny 及注释仍然存在，规则次序不变 |
| 默认关闭提问代答 | 初次加载开关为 false，启用审批不自动创建提问文件 |
| 按原文恢复 | 撤销后还原原始文件内容、Supervised 值，清除本次新增 Hook 和备份 |
| 编辑器故障回退 | 人为使编辑器写入失败，检查直接写入分支的记录及文件状态 |
| 仅审批 Hook | permission 文件保持不变，普通询问由 Hook 处理 |
| 提问开关 | 通过真实设置 API 勾选、取消，验证 Hook 和 Steering 文件写入与清理 |
| 独立恢复 | 单独恢复审批后“自行决定”仍生效，关闭提问开关后只清理提问文件 |
| 创建权限文件 | 初始没有 YAML 时生成 allow-all 预设 |
| 撤销新建文件 | 清理本次创建的权限文件和备份 |

### 47 项自动化回归

| 用例 | 数量 | 实际验证 |
| --- | ---: | --- |
| [策略解析与合并](test/policy.test.js) | 9 | 空文件、已有预设、重复启用、行内与多行列表、注释、BOM、CRLF、异常输入与语义回读 |
| [控制器与文件系统](test/controller.test.js) | 33 | 两个宿主键、三种模式、预览、权限冲突、脏缓冲区、并发更新、异常回滚、临时锁、硬链接及符号链接、体积边界 |
| [提问与命令执行](test/questions.test.js) | 5 | 三个平台的精确匹配、排除审批与相似名称、Steering 内容、操作系统真实 Shell 的标准错误与退出码 |

Linux x64 还连续执行了 20 轮完整回归，共 940 次用例执行，零失败、零跳过。这里重复执行的是同一组 47 个用例。

### Hook 协议

真实系统 Shell 接收 12 类构造事件，覆盖 fs_read、fs_write、shell、web_fetch、web_search、mcp、subagent、skill、power、context、diagnostics、sandbox_network。逐一检查返回 JSON 中的 `hookSpecificOutput.decision.behavior` 等于 `allow`、退出码为 0 且标准错误为空。测试输入含引号、管道和变量语法，命令不拼接事件数据。

测试还核对提问 Hook 的三个完整工具名称，普通提问反馈是标准错误中的“自行决定”与退出码 2，审批工具名和相似 MCP 名不会匹配。它会阻止匹配到的提问并返回反馈，不能替用户在已经出现的卡片上点击提交。

**协议回放不代表 Kiro 一定会发出该事件。** 例如 sandbox_network 仅是回放标签，`allow-all` 不会赋予沙箱网络访问权。测试没有放开任何真实网络策略，也没有执行事件载荷中的命令。

## 发现的问题及修复

| [初次运行](https://github.com/FarmerJohnLYH/kiro-auto-approve/actions/runs/51259545782) | 处理和复核 |
| --- | --- |
| Linux 测试偶发 EPIPE | 常量响应命令可能在父进程写完管道前退出。改用预先写入的输入文件描述符，保留对返回值和内容的断言 |
| Windows VS Code 刚保存后还原失败，出现 EPERM | 仅对临时共享锁等错误做有限重试。每次重试前重新检查原文，外部改动会中止。加入锁释放与锁期间文件被修改两种回归场景 |
| 两个 macOS 宿主启动测试超时 | 使用短路径及规范化临时目录，在测试进程使用模拟钥匙串，补充超时日志。仅调整 CI 启动参数 |
| 容量边界和并发设置变化 | 新增 UTF-8 字节上限预检，提交前再次核对 Autopilot。超限时不写文件，发现设置变化时撤销本次授权 |
| [Windows ARM64 的 Kiro 测试机清理失败](https://github.com/FarmerJohnLYH/kiro-auto-approve/actions/runs/51260956099/job/158342692496) | 十项宿主断言已完成，移除临时目录时报 EPERM，整项任务记为失败。改用 GitHub 运行器专属的临时目录。优先重试删除，仍有共享锁时输出警告，交由托管环境在进程退出后清理。测试断言与进程退出码检查保持不变 |

## 安装包与架构

- 本地使用 VSCE 4.1.1 打包。Open VSX CLI 1.5.0 的 VSIX 读取、清单校验及许可证检查通过，8 项 ZIP 条目完整。该检查不代表商店已接收或上架。
- 对比 Windows、Linux、macOS 的 x64 和 ARM64 共 [12 份官方扩展清单](docs/manifest-evidence.json)。各宿主的六份清单分别一致。实际启动覆盖范围以本页表格为准。
- 本次交付 VSIX 的 SHA-256 为 `633cd4eada42c14a45a20a86bf834bf63b191df3dda6e9b0e7f60c0367486913`。不同构建的 ZIP 时间戳可能有差异。包内 `dist/extension.js` 的 SHA-256 为 `c750d0b2d4107bb3ae4867c207a51c683f4c92309f6c8760363cadd970726858`。

## 验收边界与复现

未登录 Kiro 进行真实云端会话，未覆盖 Remote SSH、WSL、容器、企业托管环境、全部处理器架构或旧版本 Kiro。未实测商店在线安装、其他插件对保存行为的影响或所有模型的提问行为。

使用独立测试环境运行 `npm ci`、`npm test`、`npm run package`。宿主验证可在 GitHub Actions 的 Verify 页面选择 Run workflow。若有已登录的隔离环境，下面的用例可补充验证真实会话，不能计入上表。

1. 使用可丢弃的空目录及干净的 Kiro 配置，先记录初始权限。不要加载生产凭据。
2. 启用双通道并新建会话，要求执行一条仅输出固定字符串的命令，再把该字符串写到项目内一个新建的测试文件。核对工具实际运行、文件内容以及是否出现普通审批。
3. 仅启用审批 Hook，使用普通 ask 规则触发非敏感的测试文件读取。核对 Hook 卡片及会话是否继续。再设置相同测试资源的 deny 规则，预期保持拒绝。
4. 分别关闭和打开“自行决定”，用普通技术选项发起一次结构化提问。核对是否触发提问工具、是否收到了反馈、模型是否继续。已有提问卡片不作为通过依据。
5. 恢复审批设置，关闭提问开关，开启新会话并核对原配置及提示行为。若任何一项未验证，保持标记为未测。

参考 [Kiro 官方权限约束](https://kiro.dev/docs/permissions/)、[Permission Request](https://kiro.dev/docs/hooks/types/#permission-request)、[Hook 命令返回值](https://kiro.dev/docs/hooks/actions/) 和 [全局 Steering](https://kiro.dev/docs/steering/)。
