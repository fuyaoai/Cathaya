# 🌲 Cathaya

> **不抢戏的 Markdown 阅读编辑器。**
> 双击 .md 就能用，左侧管好"最近 + 文件夹"，搜索像 Spotlight 一样统一。

## 理念

> 像 Preview.app 看 PDF 那样看 `.md`——打开即用、改即存、不抢戏。

不建 vault / 不加同步 / 不要知识图谱。文件始终在用户自己的硬盘上。

**对标**：Verso 的轻 + Typora 的侧边栏/搜索 − Obsidian 的重量

## 当前阶段

🚧 **P0 · 地基 + 第一次冒烟**（开发中）

完成 P0 后能：
- 双击 `.app` 看到窗口
- 看到 "🌲 Cathaya" 标题
- 在 Tiptap 编辑器里打中文

## 完整规划

见 `PRD.md`（v0.4）

## `cathaya` CLI —— 让 AI 检索你的知识库

Cathaya 的长期定位是**既方便人阅读，也方便 AI 读取检索**。`cathaya` 是后半句的第一步：
一个**只读**的命令行工具，让外部 AI 助手（Claude Code 等）能搜你的 Markdown 笔记。

没有它的时候，AI 要「从我笔记里找找关于 X 的内容」只能一个文件一个文件地翻——
慢、漏、烧上下文。有了它，一条命令拿到排好序的结果，而且**知道自己有没有漏**。

实测：827 个文件 6.8 MB，**70ms** 扫完（所以刻意不建索引——没有派生数据就没有失效问题）。

### 构建 + 安装

```bash
cd src-tauri
cargo build --release -p cathaya-cli

# 软链到 PATH 上（用软链而不是拷贝，重新构建后自动生效）
ln -s "$PWD/target/release/cathaya-cli" ~/.local/bin/cathaya
cathaya --version
```

> bin 名是 `cathaya-cli` 而不是 `cathaya`：app 的可执行文件已经叫 `cathaya`
> （`Cathaya.app/Contents/MacOS/cathaya`），而 macOS 文件系统大小写不敏感。
> 用户和 AI 看到的命令名仍然是 `cathaya`，靠软链实现。

### 五条命令

```bash
cathaya search "定价" --json          # 全文搜索，按相关度排序（--limit 默认 10）
cathaya show   "定价策略" --json      # 打印全文（认路径 / 文件名 / H1 标题）
cathaya path   "定价策略"             # 只打印绝对路径，方便管道
cathaya list   --json                 # 列出范围内所有笔记
cathaya open   "定价策略"             # 在 Cathaya 里打开（--print 只打印不启动）
```

搜索范围 = **Cathaya 里已导入的文件夹 + 最近打开过的文件**，和侧边栏看到的一致，
不需要额外配置。`--dir <路径>` 可以显式限定。

### 三条硬规矩

- **只读，绝不写。** 二进制里不存在任何写文件的调用。
- **`private: true` 是无绕过的硬闸。** frontmatter 里标了的笔记对这个工具完全不可见，
  没有任何参数能让它露出来，而且**不计入总数**（否则「共 93 条只给你 92 条」会泄露它的存在）。
- **stdout 只放数据**，所有提示/警告/错误走 stderr。所以
  `cathaya search x --json > out.json` 一定是纯合法 JSON。

`--json` 的字段是锁死的契约（只准加、不准改、不准删），由 `crates/cathaya-cli/tests/cli.rs`
里的 16 个测试钉住——改字段名会让所有照着它写的 AI 提示词**静默**失效。
详见 `PRD.local.md` §13.5。

### 给 AI 装说明书

把 `SKILL.md` 放进 AI 的 skill 目录（Claude Code 是 `~/.claude/skills/cathaya/`），
AI 就会在用户提到「我笔记里…」时自动调用它。

## 许可证

**Apache License 2.0**（基础框架）+ 未来增值功能专有（Open Core 模式）

详见 `PRD.md` 附录 B
