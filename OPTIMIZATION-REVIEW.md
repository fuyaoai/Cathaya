# Cathaya 优化方向评审

> 评审人视角：高级产品经理 + 交互设计
> 评审日期：2026-11-02 · 基于代码版本：v0.0.1（PRD.local.md v0.9，M2 收尾期）
> 证据来源：全部前端组件源码（18 个文件）通读 + 浏览器实测（dev server + DOM/计算样式检查）+ 基线校验。未做像素级视觉走查（当前会话无法查看截图），涉及视觉的结论均以代码为准。

---

## 0. 总览判断

**Cathaya 的底子是好的，现在缺的不是功能，是"最后一层皮"。**

- 产品定位清晰且稀缺（"不抢戏的 Markdown 查看器"，Preview.app 范式），PRD 的决策记录质量非常高，竞品空档真实存在；
- 工程基础扎实：svelte-check **0 错 0 警**，**44 个单测全过**，Rust 侧按 crate 分层干净，虚拟滚动/原子写/竞态防护这些硬骨头都啃过了；
- 设计语言有明确主张（一整块、无分割线、悬浮卡片、同心圆角 26−8=18），且已经落地成 CSS 变量体系。

问题在于：**设计语言只做到了"布局层"，没做到"控件层和动效层"。** 布局是"一整块的高级"，但按钮、焦点、动画、暗色细节还是"工程师随手写的"——这正是你感觉"按钮体验和视觉体验不够高级"的根源。好消息是：这一层的改造几乎全是 CSS/组件级工作，零架构风险。

---

## 1. 产品视角：路线图判断

PRD 里程碑：M2 收尾（侧边栏 ✅、内容搜索 ✅、软链接 ✅）→ M3「沉浸模式 + 体验打磨（Zen、性能、主题、空状态、设置）」。

**本次你提出的"UI 更美观自然、更高级"恰好就是 M3 的前半段。** 建议：

1. **在 M2 → M3 之间立一个"M2.5 · 视觉打磨冲刺"**（预计 1~2 周纯前端），把下文第 2、3 节做完。理由：Zen 模式等新功能会继续叠加界面，先把控件层的地基打好，新功能白拿质感；反过来先做功能再补质感，返工面更大。
2. M2.5 不加任何新功能，只做：交互三态补全、动效补全、暗色 bug 修复、控件视觉统一、浮层外壳组件化。**完成标准可以定成可验收的一句话：「盲测分不出这是网页还是原生 App」。**
3. 下一批功能优先级建议（对齐 PRD 已有的 ❌ 项，按"感知价值 ÷ 成本"排序）：
   - ⌘P 空查询显示最近文件（PRD C.4 ❌，半天，高频路径立竿见影）
   - 右键菜单键盘导航（↑↓/回车，macOS 原生感的关键缺口，1 天）
   - 字体 / 行宽设置（PRD C.7 ❌，写作工具的长期高价值项）
   - Zen 模式（M3 正项，依赖控件层地基完成）

---

## 2. UI/交互优化（你点名要的重点）

按影响面从大到小分四层。每条都带代码位置，可直接开工。

### 2.1 交互状态层：按钮"不高级"的真正根源

产品判断：所谓"高级感"的按钮 = **三种状态都有反馈 + 反馈有节奏**。现在 hover 有（部分），active 和 focus 完全没有，部分 hover 还是廉价写法。

| # | 问题 | 证据 | 改法 |
|---|------|------|------|
| A1 | **全应用没有 `:active` 按压态**，点击没有任何"按下去"的反馈 | 全项目无一处 `:active` 样式（仅 splitter 的 `.active` class） | 全局约定 `button:active { transform: scale(0.97) }` 或加深底色；主按钮用 `translateY(0.5px)` |
| A2 | **键盘焦点完全不可见**：没有任何 `:focus-visible` 样式 | 浏览器实测：focus 后 `outline: none`；全项目 grep 无 focus-visible | 在 global.css 定义一个 focus ring token（如 `outline: 2px solid color-mix(in srgb, var(--cathaya-accent) 60%, transparent); outline-offset: 1px`），套给所有交互元素。桌面 App 的键盘用户恰恰是 Markdown 重度用户的核心习惯 |
| A3 | 主按钮 hover 用 `opacity: 0.85`，廉价感最明显的一处 | App.svelte `.welcome-btn:hover { opacity: 0.85 }` | 主按钮 hover 应该是"变亮/变深的同色系偏移 + 微阴影抬升"，透明度渐隐会让按钮看起来"坏了" |
| A4 | 欢迎页主按钮 `font-weight: 400`、圆角 6px | App.svelte `.welcome-btn` | 主 CTA 用 500/600 字重；圆角建议全 app 统一一套（见 2.4 token） |
| A5 | 部分 hover 瞬变、部分 0.12s、部分 0.15s，节奏不统一 | 实测 icon-btn 无过渡；seg-cell 0.12s；welcome-btn 0.15s | 定义 `--motion-fast: 120ms; --motion-base: 180ms` 两个时长 + 一个 easing，全 app 统一 |
| A6 | 外部修改条的按钮（`.bar-btn`）没有 hover 态 | App.svelte `.bar-btn` 无 :hover | 补 hover；`.bar-btn.primary` 的 `background: currentColor` 技巧在 focus 时会露馅 |
| A7 | 内容区 ⋯ 按钮 `opacity: 0.6` 常驻，可发现性弱 | App.svelte `.content-dots` | 这是刻意的低调，可以保留，但建议 hover 延迟出现 tooltip 之外，首次打开文件时提示一次（或 opacity 提到 0.75） |

### 2.2 视觉一致性层：图标、颜色、选中态

| # | 问题 | 证据 | 改法 |
|---|------|------|------|
| B1 | **文本字形当图标混用**：Tab 关闭 `×`、新标签 `+`、各区 ⋯、Toast 关闭 `×`、脏标记 `●`、占位符 `·`，而项目明明有统一 SVG 图标系统（Icon.svelte） | Tab.svelte / TabBar.svelte / Sidebar.svelte / ToastHost.svelte | Icon.svelte 补 `dots`（三个点）和复用 `xmark`/`plus`；字形渲染随字体变，和 SVG 线条混排是"差一点"的常见来源 |
| B2 | **选中/hover 一律实心绿底白字**，视觉过重且暗色下对比度不达标 | Sidebar `.recent-item.selected`、FolderTree `.entry.selected`、QuickOpen `.quick-open-result.active`、ContextMenu `.item:hover`、CommandPalette `.cmd-result.active` 全部 `background: var(--cathaya-accent); color: white` | 建议：普通 hover 用中性浅底（`--cathaya-hover`），**当前文件**和键盘选中用 accent 浅色调（`color-mix(accent 12%, transparent)` + accent 文字），只在"批量选中的确定态"用实心 accent。macOS 原生（Finder/Spotlight）都是这个策略。同时解决暗色下白字配 `#5fb487` 亮绿 ≈ 2:1 的可读性问题 |
| B3 | **暗色模式硬伤**：QuickOpen 内容高亮 `<mark>` 背景 `#fff3a3` + `color: inherit`，暗色下浅黄底配浅灰字几乎不可读 | QuickOpen.svelte `.file-name :global(mark)` | 高亮色走 token：亮色 `#fff3a3`、暗色 `rgba(255,214,0,0.28)` + 文字用 `--cathaya-fg`（或沿用 global.css 里 `.cathaya-find` 的半透明黄做法） |
| B4 | danger 红 `#dc2626`、warning 琥珀 `#d97706` 硬编码散布 6+ 处，不随主题调整 | ContextMenu（danger）、ToastHost（error）、DocSearch（无结果）、App.svelte（status-saving/status-error）、Tab（脏点）、FolderTree（loop） | 收进 token：`--cathaya-danger / --cathaya-danger-soft / --cathaya-warning`，暗色各给一档更柔和的值 |
| B5 | 设置面板 checkbox 没设 `accent-color`，是系统默认蓝；侧边栏的 checkbox 是绿色 | SettingsPanel `.row input` 只有 margin/cursor | 全局 `input[type="checkbox"] { accent-color: var(--cathaya-accent) }` 一行解决 |
| B6 | 阴影四处手写、深浅不一：浮层 `0 8px 32px .3`、菜单 `0 4px 16px .15`、Toast `0 4px 16px .18`、激活 Tab `0 1px 3px .08` | QuickOpen / ContextMenu / ToastHost / Tab 各自的 box-shadow | 归并为三级 token：`--shadow-1`（卡片）、`--shadow-2`（菜单/Toast）、`--shadow-3`（模态浮层）；且暗色模式浮层阴影应更重，现在的暗色和亮色共用一套写死的值 |

### 2.3 动效层：从"能用"到"原生感"差距最大的一层

产品判断：macOS 应用"贵"的体感，一半来自动效的克制和一致。现在所有浮层和 Toast 都是**瞬间出现/消失**，和整体"一整块"的静奢语言不匹配。

| # | 问题 | 改法 |
|---|------|------|
| C1 | ⌘P / ⌘⇧P / 设置 / 导出四个浮层无入场动画 | 用 Svelte 自带 `transition:fly`（y: 8~12px + 150ms + ease-out）做弹出，`fade` 100ms 做遮罩；这个成本极低但感知极强 |
| C2 | Toast 弹入弹出生硬 | `fly(y: 10px, 150ms)` + 出场 `fade`；多条堆叠已有容器，无需额外处理 |
| C3 | 提示条（外部修改/大文档）无过渡 | 出现用 height+fade 100ms，避免内容突然跳一下 |
| C4 | 侧边栏折叠已有 0.15s 宽度过渡（好），但 Tab 激活切换无过渡 | Tab 底色/阴影加 120ms 过渡即可 |
| C5 | 菜单（ContextMenu）无淡入 | 60~80ms fade + scale(0.98→1)，这是原生菜单的标准手感 |

### 2.4 布局与排版层

| # | 问题 | 改法 |
|---|------|------|
| D1 | 字号散乱：0.65 / 0.7 / 0.72 / 0.73 / 0.75 / 0.78 / 0.8 / 0.82 / 0.83 / 0.85 / 0.88 / 0.9 / 0.95 / 1.05 / 1.1rem 共 15 档 | 收成一套 5~6 档字阶 token（如 11/12/13/15/17/20），一次性全项目替换。这是"看起来专业"的低成本大项 |
| D2 | 编辑器正文排版是浏览器默认级：h1/h2 仅改字号，无标题节奏、无链接 hover、图片无 max-width 约束、表格无斑马纹 | 编辑器是这个产品的"主舞台"，值得专门调一版 prose 样式：标题字距收紧、段间距节奏、`img { max-width: 100%; border-radius: 6px }`、th 底色 + 斑马纹、链接 hover 变色。半天工作量，阅读体验质变 |
| D3 | 状态栏 0.72rem + `opacity: .7` 双重弱化，重要信息（保存状态出错时）太隐蔽 | 出错态要突出（danger 色 + 不透明），正常态保持低调即可 |
| D4 | DocSearch 输入框固定 160px 宽，长关键词被裁 | `width: clamp(160px, 30vw, 320px)` 或聚焦时展开 |

---

## 3. 代码优化方向

### 3.1 基线（先说结论：健康）

- `pnpm check`：**0 errors, 0 warnings**
- `pnpm test`：**44/44 通过**（6 个测试文件：runes/selection/flattenTree/htmlRewriter/exportPdf/fileSync）
- 本次评审未修改任何文件，以上为改动前基线。

### 3.2 结构性问题（按收益排序）

| # | 问题 | 证据与影响 | 建议 |
|---|------|-----------|------|
| E1 | **App.svelte 已成"上帝组件"（1050 行）**：全局快捷键、导出流程、新建文件逻辑、内容区菜单、状态栏派生全部内联 | 每加一个全局快捷键/命令面板命令都要再改这个文件 | 拆三块：`shortcuts.ts`（注册式快捷键表，顺带解决命令面板和快捷键双维护）、`exportFlow.ts`、`newFileFlow.ts`。App.svelte 回到 <400 行的纯布局 |
| E2 | **四个浮层外壳是四份复制粘贴**：`.xxx-backdrop` + dialog 壳 + 头部 + Esc 处理 + `onclick` 停止冒泡，QuickOpen/CommandPalette/SettingsPanel/ExportDialog 各 ~60 行雷同 | 改一次阴影/圆角/动画要改四处——2.3 的动效改造正好被它放大 | 提取 `OverlayShell.svelte`（props: 标题/宽度/onClose，slot 内容），动效和焦点管理只写一次 |
| E3 | **QuickOpen 打开时的逐目录 IPC 递归**：`collectFiles` 前端对每个目录发一次 `listDir` invoke，500 个文件夹 = 500 次 IPC 才能出全量文件名候选 | QuickOpen.svelte `loadAllFiles` | 后端加一条 `list_all_files(folders)` 命令一次返回（cathaya-core 的 scope/ignore 逻辑现成）；顺带解决 PRD C.4 记录的"最近列表孤立文件搜不到"——范围模型后端已有 |
| E4 | ErrorOverlay 在生产构建也生效：劫持 `console.error`（且不恢复）、给最终用户看原始堆栈 | main.ts / ErrorOverlay.svelte | 用 `import.meta.env.DEV` 门控；错误上报类需求等公测再说 |
| E5 | danger/warning 色值在 6 处重复定义 | 同 B4 | token 化后消掉 |

### 3.3 小项（顺手做）

- Icon.svelte 的 if/else 链在 17 个图标规模下没问题，加到 25+ 再改成 path map；
- `Sidebar.svelte` 里 `展开最近 (N)` 的表达式 `unpinnedCount + (sidebar.recent.length - unpinnedCount) > 0` 恒等于 `recent.length > 0`，绕了一圈（Sidebar.svelte 底部 all-collapsed 区域）；
- CommandPalette 只有 5 条命令且快捷键表散在 App.svelte，做 E1 时会自然收拢；
- UI 交互层（菜单、浮层、拖拽）无测试——M2.5 改动大量 CSS，风险低可不补；但 E1/E2 的行为重构建议补 store 级测试。

---

## 4. 建议执行顺序

**第一批 · M2.5 视觉打磨（纯 CSS/组件，1~2 天可完，感知提升最大）**
1. Token 补全：shadow ×3、motion ×2、danger/warning、focus ring（global.css 一处）
2. 交互三态：`:active` + `:focus-visible` 全局套用；修主按钮 hover（A1-A7）
3. 暗色 bug：QuickOpen mark、选中态对比度（B2/B3）
4. 图标统一：`×/+/⋯/●` 换 SVG；checkbox accent-color（B1/B5）
5. 浮层 + Toast + 菜单动效（C1/C2/C5）

**第二批 · 结构清理（1~2 天，为后续铺路）**
6. OverlayShell 组件化（E2）
7. App.svelte 拆分：快捷键表 + 导出流程（E1）
8. QuickOpen 文件列表后端化（E3，顺带修"孤立文件搜不到"）

**第三批 · 回到 M3 正轨（按 PRD）**
9. 编辑器 prose 排版精调 + 字体/行宽设置（D2）
10. ⌘P 空态显示最近、右键菜单键盘导航
11. Zen 模式（M3 正项）

---

## 附：本次实测记录

- dev server（vite）启动正常；浏览器内打开因无 Tauri 后端显示 ErrorOverlay（预期行为，恰好证明 E4 的问题：生产环境任何未捕获异常都会给最终用户看原始堆栈浮层）。
- 暗色模式切换（三格开关）工作正常，`data-theme` 正确写入，核心变量切换正常。
- 实测确认：按钮 focus 后无可见轮廓（`outline: none`）；欢迎页主按钮 `font-weight: 400`。
