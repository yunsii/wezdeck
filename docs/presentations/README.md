# Presentations · WezDeck

四篇 long-form 文章，受众和阅读时长各不一样。前三篇分别覆盖产品现状、演进史和个人视角；第四篇是独立的 Web 性能治理专题。

## 选哪一篇？

| 你想看 | 读这篇 | 时长 |
|---|---|---|
| WezDeck 现在长什么样 / 5 大特性 / 双 picker + tab 可见性 / 怎么试 | [`ai-workspace-sharing-outline.md`](./ai-workspace-sharing-outline.md) | ~10 分钟 |
| 为什么会走到这里 / v0 → v6 演进史 / 一天日常循环 / 设计原则 | [`ai-dev-environment-evolution.md`](./ai-dev-environment-evolution.md) | ~30 分钟 |
| 作者前端视角的 personal reflection（IPC / exe 交付 / 多语言收口 / AI 协作怎么做的） | [`personal-terminal-platform-v1.0.md`](./personal-terminal-platform-v1.0.md) | ~8 分钟 |
| Web 页面 GPU 渲染与合成层治理：问题定位、实现原则、逐帧验收 | [`web-gpu-compositing-governance.md`](./web-gpu-compositing-governance.md) | ~15 分钟 |

## 前三篇的内核分工

```
                outline             evolution            v1.0
              "现在长什么样"        "为什么会到这里"      "对作者意味着什么"
                  │                       │                   │
              5 大特性详解            v0 → v6 时间线        前端第一次做的几件事
              Alt+/ + Alt+x 双 picker   一天 173 次按键切面    （C# / IPC / exe / 多语言）
              tab 可见性 + focus weight 两条贯穿设计原则        AI 协作六步循环
              5 层架构表              v5 A–E 收口叙事        为什么这件事变得可行
                  │                       │                   │
                  └── 受众：社区 + 同事新人 ──┴─ 受众：想深读的同事 ─┴─ 受众：同行前端
```

特性详细形态在 outline 里讲一次，evolution / v1.0 引用回 outline；演进史在 evolution 里讲一次，outline / v1.0 不重复；前端个人成长视角在 v1.0 里讲一次，evolution / outline 不重复。

## 一些链接

- 项目源码 + docs 总入口：[`../../README.md`](../../README.md)
- 完整 docs 路径：[`../README.md`](../README.md)
- 仓库（保留原名）：`wezterm-config`，对外品牌：**WezDeck**
