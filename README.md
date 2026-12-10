# 🌲 Cathaya

> **不抢戏的本地文档阅读器。** 双击就能看，左侧管好「最近 + 文件夹」，搜索像 Spotlight 一样统一。

Markdown 原生支持，PDF / HTML 兼容阅读。

![Cathaya 主界面](docs/screenshot-main.png)

---

## 为什么做这个

**阅读器的本质是方便阅读，不是卡格式。**

Markdown 之所以是起点，是因为它在纯文本上的便携性——不是因为它高贵。但现实里，PDF 是人类最常见的文档格式，HTML 在 AI 环境下承载的信息会越来越多。两种都该能读。

同时，市面上「笔记软件」的默认假设是**你要建立一个知识体系**：建 vault、搭双链、上图谱、再同步到云。很多人只是想在访达里双击一个 `.md`，看完，改两行，关掉。

Cathaya 就是那个东西。它的参照系不是 Obsidian，是 **Preview.app 看 PDF**。

- 不建 vault
- 不加同步
- 不替你决定「什么该记」
- 文件始终留在你自己的硬盘上

**对标**：Verso 的轻 + Typora 的侧边栏/搜索 − Obsidian 的重量。

## 特性

**双链（0.3.0 起，默认安静）**
- 正文里写 `[[另一个文件名]]`，渲染成可点的高亮；点一下跳过去
- 文档末尾自动列出「哪些文件提到了本文」和「本文提到了谁」，没有就是空的、不占地方
- 右上角 ⋯ → 知识图谱：只画**互相有引用**的文件，孤立节点不出现
- **不建 vault、不写额外文件**：`[[...]]` 始终是原文里的几个字符，
  用 Obsidian 打开照样认；Cathaya 关闭后硬盘上不留任何索引文件

**阅读**
- Markdown 所见即所得（Tiptap v3），打开即读、改即存
- PDF 内嵌查看、HTML 只读渲染（AI 生成的报告、导出的单页应用都能直接看）
- 正文排版按中文调过：16px / 行高 1.85 / 行宽 600px（约 37 字）/ 段距 1.9em
- 全局字号三档（小 14 / 中 16 / 大 18），影响整个界面
- 亮色 / 暗色 / 跟随系统；沉浸模式

**找东西**
- ⌘P 快速打开：文件名 + 正文模糊搜索，一个框搞定
- ⌘⇧P 命令面板
- ⌘F 页内查找
- 侧边栏「最近」+「文件夹树」，虚拟滚动（几千个文件不卡）

**文件系统**
- 符号链接、Finder 替身都能正确识别
- 关窗落盘 + 目录监听：外部改动会提示，不会静默覆盖你的编辑
- 批量选择、拖拽、右键菜单完整

**AI 协作**
- 内置只读 CLI `cathaya`，让 AI 助手能检索你的笔记（见下）
- `private: true` 是硬闸门：标了这个的文件对 AI 完全不可见，且不计入总数

## 安装

目前只通过源码构建（还没做签名分发的安装包）。

**前置**：macOS 12+、Node 20+、pnpm、Rust 1.85+

```bash
git clone https://github.com/fuyaoai/Cathaya.git
cd Cathaya
pnpm install
pnpm tauri build          # 产物在 src-tauri/target/release/bundle/
```

开发模式：

```bash
pnpm tauri dev
```

## `cathaya` CLI —— 让 AI 检索你的笔记

长期定位是**既方便人阅读，也方便 AI 读取检索**。`cathaya` 是后半句的第一步：一个**只读**命令行工具。

没有它的时候，AI 要「从我笔记里找找关于 X 的内容」只能一个文件一个文件地翻——慢、漏、烧上下文，而且没有相关度排序。有这个工具，一条命令拿到排好序的结果，而且**知道自己有没有漏**。

刻意不建索引：825 个文件 6.8 MB，全量扫一遍 **70ms**。没有派生数据，就没有索引失效问题。

```bash
cd src-tauri
cargo build --release -p cathaya-cli
ln -s "$PWD/target/release/cathaya-cli" ~/.local/bin/cathaya
cathaya --version
```

> bin 名是 `cathaya-cli` 而不是 `cathaya`：app 的可执行文件已经叫 `cathaya`，而 macOS 文件系统大小写不敏感。用户看到的命令名仍然是 `cathaya`，靠软链实现。

### 五条命令

```bash
cathaya search "定价" --json         # 全文搜索，按相关度排序
cathaya show   "定价策略" --json     # 打印全文（认路径 / 文件名 / H1 标题）
cathaya path   "定价策略"            # 只打印路径，方便管道
cathaya list   --json                # 列出范围内所有笔记
cathaya open   "定价策略"            # 在 Cathaya 里打开（--print 只打印不启动）
```

`--dir` 是全局参数，每条命令都能用。

### 给 AI 用的三个设计

**1. 翻页，不重不漏**

```bash
cathaya search "定价" --json --limit 10              # nextOffset: 10
cathaya search "定价" --json --limit 10 --offset 10  # nextOffset: 20
```

契约：两次调用拼起来 == 一次拿全。`nextOffset` 为 `null` 就是到底了。`list` 默认只给 10 条——几千篇笔记一次全吐会把上下文烧光。

**2. 稳定的错误码**，别按中文文案分支（文案会改）：

| 码 | 含义 |
|---|---|
| `E_NOSCOPE` | 没有可搜索的范围 |
| `E_NOTFOUND` | 找不到这篇笔记 |
| `E_PRIVATE` | 被 `private: true` 拦下 |
| `E_IO` | 读文件失败 |

**3. stdout 只放数据**，提示全部走 stderr。`--json` 的字段名是锁死的契约，只准加不准改（有测试逐个点名守着）。

## 技术栈

| | |
|---|---|
| 外壳 | Tauri 2（Rust） |
| 前端 | Svelte 5 + TypeScript |
| 编辑器 | Tiptap v3（ProseMirror） |
| 内核 | `cathaya-core`（纯逻辑，不依赖 GUI，49 个测试） |

分层是刻意的：`cathaya-core` 不知道 GUI 的存在，CLI 和 app 都只是它的调用方。所以将来想加 MCP 或者别的入口，不用碰业务逻辑。

## 开发

```bash
pnpm check                # svelte-check：类型 + 无障碍
pnpm test                 # vitest：前端单测
cd src-tauri && cargo test --workspace   # Rust（含 CLI 契约测试）
```

`--workspace` 不能省：`src-tauri` 是 workspace 根，底下还有两个 crate。不加这个参数，它们 71 个测试会静默不跑——CI 全绿但契约没人守。

### 发版

```bash
scripts/release.sh patch      # 0.2.0 → 0.2.1  ← 默认用这个
scripts/release.sh minor      # 0.2.1 → 0.3.0  ← 只在有实质新功能时
scripts/release.sh 0.5.0      # 指定版本
```

**默认 patch。** 修 bug、调样式、改文案、优化性能，一律走 patch。
minor 留给「用户能明显感觉到多了一个能力」的版本，别为了凑数去动它。

一条命令做完：同步四处版本号 → 提交 → 打 tag → 构建 → 打 dmg → 发 GitHub Release。

**发之前必须先在 `CHANGELOG.md` 里写好那一节**——版本说明是给人看的，
不该由脚本从 commit message 拼出来。脚本只负责把它搬进 Release notes。

## 状态

**v0.1.0**（2026-12-08）——第一个带版本号的版本。改动见 [CHANGELOG.md](CHANGELOG.md)。

只支持 macOS。跨平台没有排期。

## 许可与商业模式

[Apache-2.0](LICENSE)。版权与第三方依赖声明见 [NOTICE](NOTICE)。

用 Apache-2.0 而不是 copyleft，是希望它容易被拿走用——包括商业场景，也包括拿去改造成别的东西。项目的可持续性不靠限制别人，靠把东西做好。

**关于 Open Core**：本仓库是完整的、可独立使用的产品，不是「功能阉割的社区版」。如果有商业化的一天，增值部分（云同步、团队协作、托管服务这类需要跑服务器的东西）会作为**独立模块**存在，不会把现有功能搬走。

这条边界写在这里是为了让贡献者放心：你提的 PR 会留在这个仓库里，以这个许可证发布。

## 致谢

- 图标与交互参考了 macOS 与 Typora、MarkText、Zed 的公开实现
- 中文排印参数受益于社区里公开的排印实测数据
