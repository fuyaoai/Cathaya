# 🌲 Cathaya

**简体中文** | [English](./README.md)

**一个不抢戏的 macOS 本地文档阅读器。** 双击就能看，看完改两行，关掉。不建 vault、不同步、不要账号——
Markdown 是原生格式，PDF 和 HTML 同样读得舒服。

![Cathaya 主界面](docs/screenshot.png)

## 为什么做这个

阅读器的本质是方便阅读，不是卡格式。Markdown 是起点，因为它在纯文本上便携——不是因为它高贵。
而现实里 PDF 是最常见的文档格式，HTML 则是 AI 生成内容最常落地的形态，三种都该能读。可大多数笔记软件
默认你要建一个知识体系：建 vault、搭双链、开图谱、同步到云。很多时候你只是想在一个 `.md` 上双击、
读完、改两行、关掉。Cathaya 的参照系是 Preview.app，不是笔记平台。

- 不建 vault、不写数据库、不落任何索引文件；不同步、不要账号、不埋点
- 文件始终留在你自己的硬盘上

## 特性

**阅读** —— Markdown 所见即所得（Tiptap v3）：打开即读，改即存。`⌘/` 切到源码模式，直接看和改原始
Markdown。PDF 内嵌查看，HTML 只读渲染（AI 报告、导出的单页应用）。亮色 / 暗色 / 跟随系统三态主题、
沉浸模式（`⌘⇧Z`）、三档全局字号（`⌘+` / `⌘-` / `⌘0`），正文排版按中文调过：16px、行高 1.5、
行宽 720px。

**找东西** —— `⌘P` 快速打开，文件名**和**正文一起模糊匹配；`⌘⇧P` 命令面板；`⌘F` 页内查找。
大纲面板列出 H1–H3，点击只滚动正文、不动你的光标。侧边栏上「最近」下「文件夹」，虚拟滚动扛几千个
文件，符号链接和 Finder 替身都能正确识别。

**双链** —— `[[文件名]]`（以及 `[[文件名|别名]]`）渲染成可点的高亮。用编辑器装饰实现，磁盘上的字
一个都不改，用 Obsidian 打开照样认。文末有一块安静的反向链接区：哪些文件提到了本文、本文提到了谁。
图谱（`⋯` 菜单）按文件夹把笔记分簇，用双链连起来，一次算完——不跑物理模拟。

**文件处理** —— 原子写 + fsync，崩溃不会留下写了一半的文件。磁盘上的文件被外部改动会弹提示条让你选，
绝不静默覆盖。批量多选、把文件拖到文件夹上即移动、完整右键菜单、多标签，`⌘⇧T` 重开刚关掉的标签。

## 安装

需要 **macOS 12+**。每个 [GitHub Release](https://github.com/fuyaoai/Cathaya/releases) 都挂了
Apple Silicon 的 dmg（例如 `Cathaya_0.5.5_aarch64.dmg`）；目前还没做公证，macOS 可能会让你在
「系统设置 › 隐私与安全性」里放行。从源码构建（**Node 20+**、**pnpm**、**Rust 1.85+**）：

```bash
git clone https://github.com/fuyaoai/Cathaya.git
cd Cathaya
pnpm install
pnpm tauri build        # 产物在 src-tauri/target/release/bundle/
pnpm tauri dev          # 或者跑开发模式
```

## `cathaya` CLI —— 给 AI 的只读检索

AI 助手需要在你的笔记里检索，既不想建全文索引，也不该看到标了私密的东西。`cathaya` 就是这个
**只读**工具。

```bash
cd src-tauri
cargo build --release -p cathaya-cli
ln -s "$PWD/target/release/cathaya-cli" ~/.local/bin/cathaya
cathaya --version
```

> bin 名是 `cathaya-cli`：app 的可执行文件已经叫 `cathaya`，而 macOS 文件系统大小写不敏感。
> 用户和 AI 敲的命令名仍然是 `cathaya`，靠这条软链实现。

五条命令（`--dir` 对每条都可用）：

```bash
cathaya search "定价" --json         # 全文搜索，按相关度排序
cathaya show   "定价"  --json        # 打印全文（认路径 / 文件名 / H1 标题）
cathaya path   "定价"                # 只打印路径，方便管道
cathaya list   --json                # 列出范围内所有笔记
cathaya open   "定价"                # 在 Cathaya 里打开（--print 只打印不启动）
```

- **翻页：** `search` 和 `list` 支持 `--limit` / `--offset`，返回里带 `nextOffset`（`null` 即到底）。
  两次调用拼起来等于一次拿全，不重不漏。
- **稳定的错误码**，别按文案分支：`E_NOSCOPE`、`E_NOTFOUND`、`E_PRIVATE`、`E_IO`。
- **stdout 只放数据**，提示全部走 stderr。`--json` 的字段名是契约，只准加不准改。

## `private: true` 硬闸门

在一篇笔记的 frontmatter 里写上 `private: true`（文件开头的两行 `---` 之间），它就对 CLI 完全不可见。
闸门每次调用都现读文件头，绝不查缓存或索引——所以不存在「已经标了但还在外泄」的窗口期。
`private: yes`、`private: on`、`private: "true"` 同样算私密；读不出来的文件也当作私密；
任何参数、环境变量都捞不出来。

## 技术栈

外壳 Tauri 2（Rust），前端 Svelte 5 + TypeScript，编辑器 Tiptap v3。`cathaya-core` 装着纯逻辑，
不知道 GUI 的存在；app 和 CLI 都是它的调用方，将来要加别的入口（比如 MCP）不用碰业务逻辑。

## 开发

```bash
pnpm check                                 # svelte-check：类型 + 无障碍
pnpm test                                  # vitest
cd src-tauri && cargo test --workspace      # Rust，含 CLI 契约测试
```

`--workspace` 不能省：`src-tauri` 是 workspace 根，底下还有两个成员 crate，不加这个参数它们的测试
会静默不跑。

发版一条命令——先在 [CHANGELOG.md](CHANGELOG.md) 里写好 `## [x.y.z]` 那一节，并用 `gh auth login`
登录：

```bash
scripts/release.sh patch      # 同步版本号 → 提交 → 打 tag → 构建 → 打 dmg → 发 Release
```

## 许可

[Apache-2.0](LICENSE)；版权与第三方声明见 [NOTICE](NOTICE)。本仓库是完整产品，不是「功能阉割的
社区版」——将来如果有商业化内容，会作为独立模块存在。
