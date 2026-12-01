# CMspark 桌面界面

GitHub: [#957](https://github.com/nehcuh/cmspark/issues/957)

用户看过同一入口的两版设计后，选择了 **Google Material 3 Expressive**。安装、运行、快速对话与会议共用这套视觉语言。Apple HIG 方案保留作对照。[打开设计总览](index.html)

## 调研如何改变界面

| 实践 | 在 CMspark 中的决定 |
| --- | --- |
| [Google 的 Expressive 研究](https://design.google/library/expressive-material-design-google-research)、[字号角色](https://m3.material.io/styles/typography/applying-type) 与 [色面层级](https://developer.android.com/develop/ui/compose/designsystems/material3) | 跨平台网页和桌面宿主使用蓝紫主色、带形状的选中指示和分组按钮。大标题标识当前任务，浅色容器容纳次要操作，长文使用实色阅读面。 |
| [Apple 的 macOS 交互](https://developer.apple.com/design/human-interface-guidelines/designing-for-macos/) 与 [材质规范](https://developer.apple.com/design/human-interface-guidelines/materials) | 对照稿用窄导航、分段工具和证据检查器，材质集中在操作层。两套方案使用同一场示例会议。 |
| [Linear 的界面改版复盘](https://linear.app/now/how-we-redesigned-the-linear-ui) 与 [后续调整](https://linear.app/now/behind-the-latest-design-refresh) | 先看各种窗口中的真实内容。工具栏、文档标题、正文分别占一个清晰层级。 |
| [Slack 的真实任务测试](https://slack.design/articles/how-our-biggest-redesign-yet-came-to-be/) 与 [Raycast 的操作菜单](https://manual.raycast.com/action-panel) | 「打开侧边栏」「开始录制」「结束」等动作有文字。次要操作就近收起，保留键盘入口。 |
| [Fluent 图标](https://fluent2.microsoft.design/iconography) 与 [布局](https://fluent2.microsoft.design/layout) | 桌面各处沿用已有品牌标志，用一致的描边绘制小图标。激活、焦点、录制与离线状态各有文字或形状。 |
| [Microsoft 双窗格](https://learn.microsoft.com/en-us/windows/apps/develop/ui/controls/two-pane-view) 与 [Granola 会议笔记](https://www.granola.ai/blog/announcement) | 宽窗让正文和相关证据一起阅读；窄窗按议题依次放置原文、时间与配图。原始记录、可编辑正文、AI 待应用修改有各自的入口。 |

借鉴了 [Anthropic frontend-design](https://github.com/anthropics/skills/blob/main/skills/frontend-design/SKILL.md) 对排版与真实内容的要求，以及 [Impeccable](https://github.com/pbakaus/impeccable) 把设计批评和可测量检查分开的做法。两者仅用于设计方法。图标调研也比较了 [Lucide](https://lucide.dev/license) 与 [Phosphor](https://github.com/phosphor-icons/core/blob/main/LICENSE)。产品沿用本地品牌和线性图标，安装器以原有三端节点和 Material 色块组成插画。

## 交互约定

- 浏览器工具栏显示真实连接状态，侧边栏、个人工作台、设置可直接进入。未连接时就地说明恢复入口。
- 安装向导使用系统按钮、窗口框架、键盘顺序及所选安装目录。托盘运行反馈依据是否需要用户操作来决定呈现方式。
- Mini 的抓取、菜单、长按和快捷键保留既有语义。快速对话以输入与回复为中心，工作台承载长时间任务。
- 会前从录制入口看到当前必要的同意或设置。录制时优先显示状态和结束操作。会后围绕纪要阅读、截图证据、手工编辑和 AI 预览组织内容。普通提问只读；批量术语校订默认仅改纪要，可勾选同步转写校订稿，应用前两份稿均显示命中位置。
- 原型演示数据只存在于设计目录。产品的连接、时间、来源、录制状态和截图来自各入口已有数据。

## 设计源文件

| 入口 | 原型 |
| --- | --- |
| 浏览器工具栏与离线状态 | [两种系统对照](launcher.html) |
| 安装向导、今日工作台内容面板 | [安装](setup-today.html#setup) · [今日](setup-today.html) |
| Mini 与桌面通知 | [原生小窗](platform.html) |
| 快速对话、快速会议、桌面工作台 | [Material 快速窗口](m3-quick.html) |
| 会前、会中、纪要、AI 双稿预览 | [Material 会议](material.html) · [Apple 对照](apple.html) |

会议原型导航只展示本稿涉及的入口。正式工作台保留对话、待办、资料与活动记录。待整理候选显示聊天来源；示例截图及会议内容仅存在于原型。

## 独立评审

设计作者交叉审阅其他组的冻结 PNG，并由一名没有参与绘稿的评审者终审。检查覆盖入口与恢复、主动作、资料来源、双稿影响范围、键盘意图、桌面与窄窗。终审通过后开始产品实装。

初审发现安装完成页漏了扩展管理链接、今日候选误标为会议提取、Mini 标志在离线导图时消失、会议纪要截图发生顶端裁切。修订稿分别恢复了原生链接、真实聊天来源、内联品牌几何和完整视口。准备页与录制页展示可分别选择的画面采集状态。

| 审阅对象 | 冻结图 SHA-256 前缀 |
| --- | --- |
| 启动器／离线、安装器、今日 | `82f696fb6` / `71ee02667`、`6500c3b23`、`eaf659111` |
| Windows Mini 与通知总览 | `b07bf5a2c0` |
| 快速对话／会议、原生工作台 | `8412a6bb0` / `682d61b7c`、`cf0a007ecb` |
| 纪要及双稿预览，1360 / 390 | `08a818a39` / `f812bd45f`、`1fcb2eced` / `89e8cd0fb` |
| Apple 阅读页，仅作对照，1360 / 390 | `42919d4e0` / `dedc01e6a` |

## 产品实图与验收

| 实际入口 | 本机验收 |
| --- | --- |
| [Windows 安装向导](actual-installer.png) | 从产品 NSIS 文件编译，在独立 Windows 桌面截取欢迎页。无写入安装载荷的测试向导走到完成页，核对所选目录、扩展管理链接与启动选项。 |
| [原生 Mini](actual-native-mini.png) 与 [运行通知](actual-native-notices.png) | Windows 150% 缩放下验证长按、展开、拖动、键盘选择及退出。3 秒通知保留输入焦点，主动打开的详情持续显示至关闭；实图中的状态值为受控输入。 |
| [Chrome 工具栏](actual-launcher.png) | 在隔离浏览器配置加载生产扩展，键盘依次到达三个操作，打开个人工作台以及已挂载侧栏的设置。 |
| [今日工作台](actual-today.png) | 真实 App 接隔离数据，1440、390、320 像素下无横向溢出。键盘可展开、关闭更多工具，窄窗能经导航进入其他页面。 |
| [快速对话](actual-quick-chat.png) 与 [原生工作台页面](actual-quick-desktop.png) | 在实际页面运行聊天、录音、正常结束、确认发送、导入与失败恢复；桌面工作台在 360、390、1040 像素下核对重排。 |
| [会议桌面阅读](actual-meeting-1360.png) 与 [窄窗](actual-meeting-390.png) | 隔离会议材料和本地帧经过真实组件。390×844 的开始录制由 y=695 提前至 y=238，在 320×480 亦为 y=238。覆盖原帧定位、手编、双稿预览、未保存保护与结束回执。 |

产品截图使用受控数据。Windows Native Mini、浏览器页面和 macOS/Linux 源码各自单独验证。原生 macOS 和 Linux 图形会话未在这台 Windows 电脑上运行。
