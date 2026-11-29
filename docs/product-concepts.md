# WezDeck 产品概念

这份文档定义 WezDeck 当前的产品边界、品牌释义和对外文案。实现、首页、README 和功能说明以这里的概念分层为准。

## 一句话定位

**WezDeck 是本地优先的 AI 编程 Agent 网页会话工作台。**

人在网页里像使用 IM 一样查看多个 Agent 会话、发送消息、处理待回复并续聊。Agent 在本机持续运行；电脑和手机看到的是同一段对话，需要真实 TUI 时再按需打开终端。

## 品牌释义

**WEZ = Web Exchange Zone**：网页是人与 Agent 持续交换消息的主要入口。**Deck** 是汇总会话、注意力状态和操作的工作台。品牌名作为整体使用，不要求用户先理解缩写。

这是产品演进后的现行释义，不是原始词源：WezDeck 最初从 WezTerm 配置发展而来。起源只在项目沿革中说明；对外介绍今天的产品时，不把 WezTerm 写成网页会话的前提。

## 三层结构

| 层 | 正式名称 | 作用 | 主要入口 |
| --- | --- | --- | --- |
| 交互层 | WezDeck 网页会话工作台 | 阅读与发送消息、处理确认、发现待回复、查找和继续会话 | 本机或远程浏览器 |
| 执行层 | WezDeck Runtime 与 Agent 宿主 | 本地主机能力、会话状态、Agent 进程与持久执行 | Windows Runtime、WSL bridge/relay、tmux |
| 终端层 | 按需终端客户端 | 需要完整 TUI 时接入已有会话 | WezTerm 或 Windows Terminal |

Web 是日常工作界面，不是只展示 Runtime 指标的伴侣。Windows/WSL 上的按需终端可以选择 Windows Terminal；它的主题由独立 JSON fragment 管理，手动打开的默认终端与网页打开的终端一致。WezTerm 只提供窗口布局、主题和终端渲染，其 Lua canary 只在选择 WezTerm 插件时运行。

## 术语选择

| 场景 | 推荐用词 | 说明 |
| --- | --- | --- |
| 中文主分类 | 本地优先的 AI 编程 Agent 网页会话工作台 | 点明 Web 入口和持续对话 |
| 英文主分类 | local-first web workspace for coding-agent conversations | 描述用户体验，不绑定终端实现 |
| 交互比喻 | 像 IM 一样与多个 Agent 续聊 | 用于说明会话列表、消息和待回复，不暗示人与人聊天服务 |
| 技术定位 | 本地 AI Agent 控制平面 | 用于架构和开发者文档 |
| 品牌说明 | Web Exchange Zone | 只在 About、架构页和文档解释 WEZ |

Deck 是管理多个持续对话的工作台，不是终端标签页或卡片集合的承诺。工单目前仍是独立流程；待工单改为对话式交互并上线后，再把它纳入统一的对话叙事。

## 能力边界

WezDeck 当前解决的是与本机 AI 编程 Agent 持续协作的问题：

- 在网页里找到、阅读、发送和继续多个 Agent 会话；
- 发现等待回答、需要确认和已完成的会话；
- 在桌面和手机上接入同一主机上的会话；
- 需要时打开真实终端，保留 Agent 原生 TUI；
- 用本地 Runtime 和结构化信号观察、恢复与排查执行过程。

tmux、git worktree 和 WezTerm 是实现与接入细节，应在技术说明中准确描述，不作为首页对产品用途的首要解释。

WezDeck 当前不是通用大模型聊天站点、Agent 对外通信邮箱，或替用户自动决定任务拆分、权限和发布策略的平台。

## 首页文案基线

英文：

> WezDeck — A local-first web workspace for coding-agent conversations.

中文：

> WezDeck：本地优先的 AI 编程 Agent 网页会话工作台。

辅助说明：

> 像 IM 一样查看、回复和续聊多个 Agent 会话；Agent 在本机持续运行，终端按需接入。

首页先讲清产品用途。品牌缩写的展开和 WezTerm 起源放在架构说明中，不占用首页标题。
