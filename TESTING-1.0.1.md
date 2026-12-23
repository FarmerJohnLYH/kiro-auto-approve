# Kiro Auto Approve 1.0.1 桌面兼容性与回归记录

2026-12-23 · [运行代码](https://github.com/FarmerJohnLYH/kiro-auto-approve/tree/58c8a726e661239d2d02d974cecd091d103bc71f) · [逐机结果](qa/desktop-1.0.1.json) · [验收用例](qa/webview-cases.md) · [运行说明](qa/README.md)

**发布条件未满足。真实账号下的桌面端到端测试尚未完成。** 本轮没有真实聊天请求和可用于计算真实自动批准率的分母，真实无按钮拒绝数量也未知。没有提交 Open VSX 或 VS Code Marketplace。

## 实际执行范围

| 层级 | 结果 | 边界 |
| --- | --- | --- |
| 本地 Node.js 24 | 121/121 通过 | 包括权限写入、恢复、模型偏好、审批统计、超时、真实验收数据缺失时的拒绝逻辑和探针自测。最终本地增加了三项仅用于验收工具的测试，跨平台运行时为 118 项 |
| 离线 Chromium 159.0.8154.112 | 25/25 通过 | 合成控件和事件。包括草稿、验证码、伪按钮、取消、重绘、两次相同命令、提问变化、关闭开关和短暂的审批提示 |
| 原生桌面宿主 | 12/12 组合通过 | 实际安装并激活 VSIX。每组均核对 19 项配置及恢复断言，另观察原生模型值的变化。使用空项目和临时配置 |
| 原生 Webview 合成测试 | 12/12 组合通过 | 每组 13 张测试卡，连续扫描 3 次。监听器观察到单次授权、接受文件、“自行决定”各 1 次，无额外点击。明确拒绝显示 1 次，无完整历史，归为待证 |
| 真实账号桌面测试 | 6 个环境均无有效记录 | 当前 Linux 环境的两个 IDE 创建本地 Unix 通信套接字时均报 `listen EPERM`，在登录前停止。Windows 和 macOS 远程测试仅使用未登录的公开 CI |
| 发布包检查 | 通过 | VSCE 生成 VSIX，OVSX 1.5.0 解析包名、版本、图标并回读代码及第三方声明。将包解压至独立目录，内置启动器能启动无账号 Chromium，空页面无动作 |

## 逐机证据

每个“通过”都指本表的安装、配置和合成卡片断言。Kiro IDE 1.7.76 内置 kiro.kiroAgent 1.1.1565，VS Code 1.151.1 配合 kiro.kiro-for-vscode 1.7.76。

| 系统 | 架构 | Kiro IDE | VS Code | 真实账号 |
| --- | --- | --- | --- | --- |
| Windows | x64 | [通过](https://github.com/FarmerJohnLYH/kiro-auto-approve/actions/runs/51276824971/job/158394599149) | [通过](https://github.com/FarmerJohnLYH/kiro-auto-approve/actions/runs/51276824971/job/158394599129) | 未覆盖 |
| Windows | arm64 | [通过](https://github.com/FarmerJohnLYH/kiro-auto-approve/actions/runs/51276824971/job/158394599043) | [通过](https://github.com/FarmerJohnLYH/kiro-auto-approve/actions/runs/51276824971/job/158394599011) | 未覆盖 |
| Linux | x64 | [通过](https://github.com/FarmerJohnLYH/kiro-auto-approve/actions/runs/51276824971/job/158394598535) | [通过](https://github.com/FarmerJohnLYH/kiro-auto-approve/actions/runs/51276824971/job/158394599039) | 未覆盖 |
| Linux | arm64 | [通过](https://github.com/FarmerJohnLYH/kiro-auto-approve/actions/runs/51276824971/job/158394598937) | [通过](https://github.com/FarmerJohnLYH/kiro-auto-approve/actions/runs/51276824971/job/158394598820) | 未覆盖 |
| macOS | x64 | [通过](https://github.com/FarmerJohnLYH/kiro-auto-approve/actions/runs/51276824971/job/158394598957) | [通过](https://github.com/FarmerJohnLYH/kiro-auto-approve/actions/runs/51276824971/job/158394599300) | 未覆盖 |
| macOS | arm64 | [通过](https://github.com/FarmerJohnLYH/kiro-auto-approve/actions/runs/51276824971/job/158394599247) | [通过](https://github.com/FarmerJohnLYH/kiro-auto-approve/actions/runs/51276824971/job/158394598912) | 未覆盖 |

模型优先的附加观察中，11 组捕获到宿主改写和插件恢复两个阶段。Apple 芯片 Mac 上 Kiro IDE 的最终模型偏好符合期望，在采样期间没有观察到宿主切换中间值，不能将该组算作已证明优先覆盖。

## 界面兜底的实际边界

参考翻译插件对聊天界面结构的识别方式。本版使用独立窗口和本地进程管道，不改动 Kiro 的程序文件。普通窗口安装后自动启用权限与 Hook。界面兜底需要从原窗口启动一次独立窗口，确认该工作区受信任并登录。只接受已识别的 Kiro 扩展来源、本地聊天入口及可用控件。固定选择题没有可输入原文的区域时不选答案。

第一轮测试发现部分 VS Code 在状态栏标记出现之前已有卡片测试结果。复测加入了等待，并将窗口标记、管道、工作台与其他扩展排除都设为必验。每个测试任务从相同代码构建和安装自己的 VSIX，校对包内主程序、启动器与图标。安装和重启不手动调用启用命令。测试卡片属于隔离的测试扩展，测试脚本明确限定该来源。真实 Kiro 来源过滤器必须拒绝它。合成测试直接调用打包后的识别函数，不证明真实账号中的 Kiro 卡片能被发现，也未验证从用户菜单启动到云端接受决定的完整链路。

看到批准按钮、发出单击、收到批准、工具执行成功分别核对。只观察到拒绝终态且缺少请求过程的卡片，不能确认为无按钮直接拒绝。出现明确的真人验证、登录、提权或组织拦截时，插件不会改写限制。没有稳定 ID 的卡片在重绘后可能无法关联，界面状态读数只用于定位问题。

先前 [1.0.0 的真实 CLI 测试](TESTING-1.0.md) 使用 AWS Builder ID，19 项中 18 项符合期望，提问工具没有触发。该账号已退出。CLI、合成 Webview 和真实桌面数据分开记录。

## 复核与发布

在有真实登录的隔离设备中跑 W01–W12，核对宿主回执、文件或工具结果、重复次数、无按钮直接拒绝和提问原文。当前用例表中每个环境有 47 项观察，跨六个环境共 282 项，属于测试计划。空输入运行验收脚本得到 0 项有效记录、退出码 1，符合缺证时阻止发布的预期。未把 282 项计划写成实测失败数。

| 构件 | SHA-256 |
| --- | --- |
| 本地候选 VSIX | `57cc9edf366753f127e374f5a17298ee85865336de131379819902a94a70c697` |
| 各测试机核对的主程序 | `b6c830e6f718ee1a7c0465f382a5da7f444d2384d4b97e52e1c1e4355a956e0b` |
| 本地候选包内的界面启动器 | `44287c11384de128329a513d087220b18bd965a291bdc83ee77bede62be39039` |

每个任务各自打包，压缩包时间戳可不同。真实验收和双商店提交应使用同一个通过验收的最终候选文件。
