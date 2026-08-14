<script lang="ts">
  import { open, confirm } from "@tauri-apps/plugin-dialog";
  import { writeText } from "@tauri-apps/plugin-clipboard-manager";
  import { invoke } from "@tauri-apps/api/core";
  import { listen, type UnlistenFn } from "@tauri-apps/api/event";
  import { onMount, onDestroy } from "svelte";

  import TiptapEditor from "./lib/editor/TiptapEditor.svelte";
  import HtmlViewer from "./lib/editor/HtmlViewer.svelte";
  import PdfViewer from "./lib/editor/PdfViewer.svelte";
  import Sidebar from "./lib/sidebar/Sidebar.svelte";
  import TabBar from "./lib/tabs/TabBar.svelte";
  import QuickOpen from "./lib/search/QuickOpen.svelte";
  import CommandPalette from "./lib/search/CommandPalette.svelte";
  import ToastHost from "./lib/sidebar/ToastHost.svelte";
  import SettingsPanel from "./lib/settings/SettingsPanel.svelte";
  import ExportDialog from "./lib/export/ExportDialog.svelte";
  import PrintView from "./lib/export/PrintView.svelte";
  import { buildExportHtml } from "./lib/export/exportPdf";
  import { parseFrontMatter } from "./lib/export/templates";
  import Icon from "./lib/ui/Icon.svelte";
  import ContextMenu from "./lib/sidebar/ContextMenu.svelte";
  import type { MenuItem } from "./lib/sidebar/menu";
  import { showToast } from "./lib/stores/toast.svelte";
  import { initFileOpen } from "./lib/fileopen";

  import {
    currentFile,
    charCount,
    saveStatus,
    saveFile,
    cleanup,
    reloadFromDisk,
    keepLocalAndOverwriteDisk,
    externalChangeNotice,
    initFileSync,
    getEditorContent,
    LARGE_DOC_THRESHOLD,
  } from "./lib/stores/cathaya.svelte";
  import {
    toggleSidebar,
    sidebar,
    addFolder,
    revealInFinder,
  } from "./lib/stores/sidebar.svelte";
  import {
    tabs,
    getActiveTab,
    newTab,
    closeTab,
    activateTab,
    openFileInTab,
    hasAnyDirty,
  } from "./lib/stores/tabs.svelte";
  import { settings, initSettings } from "./lib/stores/settings.svelte";

  // 设置要尽早读，否则顶栏会先按默认值画一帧再跳。
  // 不 await：这里是模块初始化期，await 不了；读完之后 $state 变化会自己重画。
  void initSettings();

  // 启动时保证有一个空白标签（必须在首次渲染前，不能放 onMount）
  if (tabs.list.length === 0) {
    newTab();
  }

  // currentFile 跟随 activeTab 同步
  initFileSync();

  // 当前激活标签
  let activeTab = $derived(getActiveTab());

  // HTML 文件走只读渲染（HtmlViewer），PDF 走内嵌查看（PdfViewer），
  // 其他走 Markdown 编辑器
  let isHtmlFile = $derived(activeTab?.path ? /\.html?$/i.test(activeTab.path) : false);
  let isPdfFile = $derived(activeTab?.path ? /\.pdf$/i.test(activeTab.path) : false);

  // 顶栏"打开 .md"按钮
  async function pickAndOpenFile() {
    const selected = await open({
      multiple: false,
      filters: [
        { name: "Markdown", extensions: ["md", "markdown", "mdx"] },
        { name: "HTML", extensions: ["html", "htm"] },
        { name: "纯文本", extensions: ["txt", "text"] },
      ],
    });
    if (typeof selected === "string") {
      openFileInTab(selected);
    }
  }

  async function pickAndOpenFolder() {
    const selected = await open({
      directory: true,
      multiple: false,
      title: "选择文件夹",
    });
    if (typeof selected === "string") {
      await addFolder(selected);
    }
  }

  // P3 遮罩状态
  let quickOpenVisible = $state(false);
  let commandPaletteVisible = $state(false);
  let settingsVisible = $state(false);

  function showSettings() {
    settingsVisible = true;
    quickOpenVisible = false;
    commandPaletteVisible = false;
  }

  // ===== 导出 PDF =====

  let exportVisible = $state(false);
  let exportHtml = $state<string | null>(null);
  let exportDefaultTemplate = $state<string | undefined>(undefined);

  function showExport() {
    // 只对 Markdown 文件开放导出
    if (!activeTab?.path || /\.(html?|htm|pdf)$/i.test(activeTab.path)) {
      showToast("导出 PDF 仅支持 Markdown 文件");
      return;
    }
    // md 文件头写了 template 就默认选中它
    const { meta } = parseFrontMatter(getEditorContent() ?? currentFile.content);
    exportDefaultTemplate = meta.template;
    exportVisible = true;
  }

  function handleExport(templateId: string) {
    exportVisible = false;
    if (!currentFile.path) return;
    // 导出用编辑器最新内容（防抖窗口里的几键不丢）
    const content = getEditorContent() ?? currentFile.content;
    exportHtml = buildExportHtml(content, currentFile.path, templateId);
  }

  // ===== 内容区右上角 ⋯ 菜单 =====

  let contentMenu = $state<{ x: number; y: number } | null>(null);

  // 只有 Markdown 能导出 PDF（HTML/PDF 是查看类文件）
  let canExport = $derived(
    activeTab?.path ? !/\.(html?|htm|pdf)$/i.test(activeTab.path) : false,
  );

  let contentMenuItems = $derived<MenuItem[]>([
    {
      label: "导出 PDF…",
      disabled: !canExport,
      onClick: () => {
        contentMenu = null;
        showExport();
      },
    },
    {
      label: "在访达中显示",
      onClick: () => {
        contentMenu = null;
        if (currentFile.path) void revealInFinder(currentFile.path);
      },
    },
    {
      label: "复制路径",
      onClick: () => {
        contentMenu = null;
        if (currentFile.path) void writeText(currentFile.path);
      },
    },
  ]);

  function openContentMenu(e: MouseEvent) {
    e.stopPropagation();
    contentMenu = { x: e.clientX, y: e.clientY };
  }

  function showQuickOpen() {
    quickOpenVisible = true;
    commandPaletteVisible = false;
  }

  function showCommandPalette() {
    commandPaletteVisible = true;
    quickOpenVisible = false;
  }

  function closeOverlays() {
    quickOpenVisible = false;
    commandPaletteVisible = false;
  }

  // 退出前确认
  function handleBeforeUnload(e: BeforeUnloadEvent) {
    if (hasAnyDirty()) {
      e.preventDefault();
      e.returnValue = "有未保存的改动，确定退出？";
    }
  }

  function handleKeydown(e: KeyboardEvent) {
    const cmd = e.metaKey || e.ctrlKey;

    // ⌘, 设置（macOS 通用约定）
    if (cmd && e.key === ",") {
      e.preventDefault();
      if (settingsVisible) settingsVisible = false;
      else showSettings();
      return;
    }

    // 设置面板开着时，别让其他全局快捷键继续生效。
    // 面板自己也 stopPropagation 了，但那只挡得住焦点在面板里的情况；
    // 面板刚打开、焦点还在 body 上时事件是直接到 window 的，所以这里再兜一层。
    if (settingsVisible) {
      if (e.key === "Escape") settingsVisible = false;
      return;
    }

    // ⌘P 快速打开
    if (cmd && e.key === "p" && !e.shiftKey) {
      e.preventDefault();
      showQuickOpen();
      return;
    }

    // ⌘⇧P 命令面板
    if (cmd && e.shiftKey && (e.key === "P" || e.key === "p")) {
      e.preventDefault();
      showCommandPalette();
      return;
    }

    // ⌘T 新标签（单文件模式下没有"多个标签"这回事，直接不响应）
    if (cmd && e.key === "t" && !e.shiftKey) {
      e.preventDefault();
      if (settings.useTabs) newTab();
      return;
    }

    // ⌘W 关闭当前标签。
    // 单文件模式下没有别的标签可以退回去，关掉就会变成"没有任何标签"这种
    // 死状态（而且那个界面提示按 ⌘T，但 ⌘T 在单文件模式下是关掉的）。
    // 所以这里关完立刻补一个空白标签，语义变成"关闭当前文件"。
    //
    // closeTab 现在是 async（关之前要落盘），补空白标签必须等它 resolve 之后再做：
    // 同步写的话 tabs.list.length 读到的是"还没关掉"的旧长度，补不上。
    if (cmd && e.key === "w" && !e.shiftKey) {
      e.preventDefault();
      void (async () => {
        if (activeTab) await closeTab(activeTab.id);
        if (!settings.useTabs && tabs.list.length === 0) newTab();
      })();
      return;
    }

    // ⌘O 打开文件
    if (cmd && e.key === "o" && !e.shiftKey) {
      e.preventDefault();
      pickAndOpenFile();
      return;
    }

    // ⌘⇧O 加文件夹
    if (cmd && e.shiftKey && (e.key === "O" || e.key === "o")) {
      e.preventDefault();
      pickAndOpenFolder();
      return;
    }

    // ⌘S 保存
    if (cmd && e.key === "s" && !e.shiftKey) {
      e.preventDefault();
      saveFile();
      return;
    }

    // ⌘\ 折叠侧边栏
    if (cmd && e.key === "\\") {
      e.preventDefault();
      toggleSidebar();
      return;
    }

    // ⌘1-9 切标签
    if (cmd && /^[1-9]$/.test(e.key)) {
      e.preventDefault();
      if (!settings.useTabs) return;
      const idx = parseInt(e.key, 10) - 1;
      if (idx < tabs.list.length) {
        void activateTab(tabs.list[idx].id);
      }
      return;
    }
  }

  let disposeFileOpen: (() => void) | null = null;
  let disposeBeforeClose: UnlistenFn | null = null;
  // 关窗流程防重入：保存完成前用户再点关闭，忽略第二次事件
  let closing = false;

  /**
   * 关窗落盘（防丢字）：Rust 拦截了 CloseRequested 并推 cathaya://before-close。
   * 这里把未保存内容落盘，成功（或用户确认放弃）后调 close_ready 真正关窗。
   *
   * 为什么必须这么做：自动保存是 1.5s 防抖，最后几秒敲的字还没落盘，
   * beforeunload 在 Tauri 里不可靠（窗口销毁不保证触发）——不拦截的话
   * 这些内容就真的丢了。
   */
  async function handleBeforeClose(): Promise<void> {
    if (closing) return;
    closing = true;
    // 落盘当前文件（无改动时 saveFile 直接返回）
    await saveFile();
    if (currentFile.dirtyState) {
      // 保存失败：内容还在内存里，问用户是否放弃（PRD：只有落盘失败才问）
      const ok = await confirm(
        "改动没能保存成功，关闭会丢失。仍然关闭？",
        {
          title: "未保存的改动",
          kind: "warning",
          okLabel: "仍然关闭",
          cancelLabel: "取消",
        },
      );
      if (!ok) {
        closing = false;
        return; // 取消关闭，窗口保持
      }
    }
    await invoke("close_ready");
  }

  onMount(() => {
    window.addEventListener("keydown", handleKeydown);
    window.addEventListener("beforeunload", handleBeforeUnload);
    disposeFileOpen = initFileOpen();
    void (async () => {
      disposeBeforeClose = await listen("cathaya://before-close", () => {
        void handleBeforeClose();
      });
    })();
  });

  onDestroy(() => {
    window.removeEventListener("keydown", handleKeydown);
    window.removeEventListener("beforeunload", handleBeforeUnload);
    disposeFileOpen?.();
    disposeBeforeClose?.();
    cleanup();
  });

  let saveStatusText = $derived(
    saveStatus.state === "saving"
      ? "正在保存…"
      : saveStatus.state === "saved"
        ? "已保存"
        : saveStatus.state === "error"
          ? saveStatus.message
          : currentFile.dirtyState
            ? "未保存"
            : "已同步",
  );

  // 大文档模式提示（PRD §8.1）：超过阈值编辑器自动降级，
  // 提示条告知用户并允许关掉本次提示。
  let isLargeDoc = $derived(
    currentFile.path !== null && currentFile.content.length > LARGE_DOC_THRESHOLD,
  );
  let largeDocNotice = $state(true);
  // 换文件时重新显示提示（新文件可能也是大文档）
  $effect(() => {
    void currentFile.path;
    largeDocNotice = true;
  });

  let currentFileName = $derived(activeTab?.title || null);
  let currentDir = $derived(
    currentFile.path
      ? currentFile.path.substring(0, currentFile.path.lastIndexOf("/"))
      : null,
  );
</script>

<main class="cathaya-shell">
  <!-- 顶部栏：折叠按钮在红绿灯行，搜索/设置/打开按钮 -->
  <header class="cathaya-topbar" data-tauri-drag-region>
    <!-- 左侧：折叠按钮（红绿灯同一行，跟着窗口拖拽） -->
    <button
      class="sidebar-toggle"
      onclick={toggleSidebar}
      title="⌘\ 折叠/展开侧边栏"
    >
      {sidebar.collapsed ? "›" : "‹"}
    </button>

    {#if settings.showBrand}
      <div class="brand">
        <span class="logo"><Icon name="tree" size={15} /></span>
      </div>
    {/if}

    <!-- 中间：文件名信息 -->
    {#if settings.showFilePath}
      <div class="file-info">
        {#if currentFileName}
          <span class="file-name">{currentFileName}</span>
          <span class="file-path">{currentDir}</span>
        {:else}
          <span class="no-file">未打开文件</span>
        {/if}
      </div>
    {:else}
      <div class="topbar-spacer"></div>
    {/if}

    <!-- 右侧：操作按钮 -->
    <div class="actions">
      <button class="ghost-btn" onclick={showQuickOpen} title="⌘P 快速打开">
        <Icon name="search" size={15} />
      </button>
      <button class="ghost-btn" onclick={showSettings} title="⌘, 设置">
        <Icon name="gear" size={15} />
      </button>
      <button class="open-btn" onclick={pickAndOpenFile} title="⌘O">
        打开 .md
      </button>
    </div>
  </header>

  {#if settings.useTabs}
    <TabBar />
  {/if}

  {#if externalChangeNotice.visible}
    <div class="external-change-bar" role="alert">
      <span class="bar-icon"><Icon name="warning" size={15} /></span>
      <span class="bar-msg">磁盘上的文件已被外部修改</span>
      <div class="bar-actions">
        <button class="bar-btn primary" onclick={reloadFromDisk}>
          重新加载
        </button>
        <button class="bar-btn" onclick={keepLocalAndOverwriteDisk}>
          保留我的改动
        </button>
      </div>
    </div>
  {/if}

  {#if isLargeDoc && largeDocNotice}
    <div class="large-doc-bar" role="status">
      <span class="bar-msg">大文档模式：已关闭代码高亮与排版优化，保证编辑流畅</span>
      <div class="bar-actions">
        <button class="bar-btn" onclick={() => (largeDocNotice = false)}>
          知道了
        </button>
      </div>
    </div>
  {/if}

  <!-- 主体：侧边栏 + 主内容 -->
  <div class="cathaya-body">
    <Sidebar />

    <section class="cathaya-content">
      {#if activeTab && activeTab.path}
        {#if isPdfFile}
          <PdfViewer />
        {:else if isHtmlFile}
          <HtmlViewer />
        {:else}
          <TiptapEditor />
        {/if}
      {:else if activeTab && !activeTab.path}
        <!-- 空白标签 -->
        <div class="welcome">
          <div class="welcome-inner">
            <div class="welcome-brand">
              <span class="welcome-logo"><Icon name="tree" size={52} /></span>
              <h1>Cathaya</h1>
            </div>
            <p class="welcome-tagline">极简 Markdown 阅读编辑器</p>
            <p class="welcome-hint">像 Preview.app 看 PDF 那样看 .md</p>
            <div class="welcome-actions">
              <button class="welcome-btn primary" onclick={pickAndOpenFile}>
                打开 .md 文件…
              </button>
              <button class="welcome-btn secondary" onclick={showQuickOpen}>
                快速打开 ⌘P
              </button>
              <button class="welcome-btn secondary" onclick={pickAndOpenFolder}>
                添加文件夹到侧边栏
              </button>
            </div>
            <p class="welcome-shortcut">
              {#if settings.useTabs}
                ⌘P 搜索 · ⌘T 新标签 · ⌘W 关闭 · ⌘1-9 切标签
              {:else}
                ⌘P 搜索 · ⌘O 打开 · ⌘\ 侧边栏 · ⌘, 设置
              {/if}
            </p>
          </div>
        </div>
      {:else}
        <!-- 没有任何标签 -->
        <div class="welcome">
          <div class="welcome-inner">
            <p class="welcome-hint">没有打开的标签，按 ⌘T 新建</p>
          </div>
        </div>
      {/if}

      <!-- 内容区右上角 ⋯ 菜单（导出 PDF / 访达 / 复制路径） -->
      {#if activeTab?.path}
        <div class="content-actions">
          <button
            class="content-dots"
            onclick={openContentMenu}
            title="更多操作"
            aria-label="更多操作"
          >
            ⋯
          </button>
        </div>
      {/if}

      <!-- 主内容右下角状态信息 -->
      <div class="content-status">
        <span class="status-save status-{saveStatus.state}">
          {saveStatusText}
        </span>
        <span class="status-sep">·</span>
        {#if settings.useTabs && tabs.list.length > 0}
          <span class="status-tabs">
            标签 {tabs.list.findIndex((t) => t.id === tabs.activeId) + 1}/{tabs.list.length}
          </span>
          <span class="status-sep">·</span>
        {/if}
        <!-- 字符统计走 charCount store：chars = markdown 源码长度，words = 汉字+英文单词+数字 -->
        <span class="status-chars">{charCount.chars} 字符 · {charCount.words} 词</span>
      </div>
    </section>
  </div>
</main>

<QuickOpen visible={quickOpenVisible} onClose={closeOverlays} />
<CommandPalette
  visible={commandPaletteVisible}
  onClose={closeOverlays}
  onShowQuickOpen={showQuickOpen}
  onShowSettings={showSettings}
  onShowExport={showExport}
/>
<SettingsPanel visible={settingsVisible} onClose={() => (settingsVisible = false)} />
<ExportDialog
  visible={exportVisible}
  defaultTemplate={exportDefaultTemplate}
  onClose={() => (exportVisible = false)}
  onExport={handleExport}
/>
{#if exportHtml}
  <PrintView html={exportHtml} onDone={() => (exportHtml = null)} />
{/if}
{#if contentMenu}
  <ContextMenu
    x={contentMenu.x}
    y={contentMenu.y}
    items={contentMenuItems}
    onClose={() => (contentMenu = null)}
  />
{/if}
<ToastHost />

<style>
  .cathaya-shell {
    display: flex;
    flex-direction: column;
    height: 100vh;
    width: 100vw;
    background: var(--cathaya-bg);
  }

  /* 顶栏 */
  .cathaya-topbar {
    flex-shrink: 0;
    display: flex;
    align-items: center;
    padding: 0.5rem 1rem;
    border-bottom: 1px solid var(--cathaya-border);
    background: var(--cathaya-surface);
    gap: 1rem;
    padding-left: 5rem; /* 给 macOS 红绿灯按钮让位 */
    -webkit-app-region: drag;
    user-select: none;
  }

  /* 折叠按钮：红绿灯同一行 */
  .sidebar-toggle {
    flex-shrink: 0;
    width: 28px;
    height: 28px;
    background: none;
    border: 1px solid var(--cathaya-border);
    border-radius: 4px;
    cursor: pointer;
    color: var(--cathaya-muted);
    font-size: 1.2rem;
    line-height: 1;
    -webkit-app-region: no-drag;
  }
  .sidebar-toggle:hover {
    color: var(--cathaya-fg);
    background: var(--cathaya-border);
  }

  .brand {
    display: flex;
    align-items: center;
    gap: 0.4rem;
    font-weight: 600;
    color: var(--cathaya-accent);
  }

  .logo { font-size: 1.1rem; }

  .topbar-spacer {
    flex: 1;
  }

  .file-info {
    flex: 1;
    display: flex;
    align-items: baseline;
    gap: 0.6rem;
    font-size: 0.85rem;
    -webkit-app-region: no-drag;
    overflow: hidden;
  }

  .file-name { font-weight: 600; color: var(--cathaya-fg); }
  .file-path {
    color: var(--cathaya-muted);
    font-size: 0.8rem;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .no-file { color: var(--cathaya-muted); font-style: italic; }

  .actions {
    -webkit-app-region: no-drag;
    display: flex;
    gap: 0.4rem;
    align-items: center;
  }

  .ghost-btn {
    background: none;
    border: 1px solid var(--cathaya-border);
    border-radius: 4px;
    height: 28px;
    width: 36px;
    padding: 0;
    cursor: pointer;
    color: var(--cathaya-muted);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    line-height: 1;
  }
  .ghost-btn:hover {
    color: var(--cathaya-fg);
    background: var(--cathaya-border);
  }

  .open-btn {
    padding: 0.35rem 0.8rem;
    background: var(--cathaya-accent);
    color: white;
    border: none;
    border-radius: 4px;
    font-size: 0.85rem;
    cursor: pointer;
    transition: opacity 0.15s;
  }
  .open-btn:hover { opacity: 0.85; }

  /* 外部修改浮条 */
  .external-change-bar {
    flex-shrink: 0;
    display: flex;
    align-items: center;
    gap: 0.8rem;
    padding: 0.6rem 1rem;
    background: #fff3a3;
    color: #5a4a00;
    border-bottom: 1px solid #e6d455;
    font-size: 0.85rem;
  }
  @media (prefers-color-scheme: dark) {
    .external-change-bar {
      background: #5a4a00;
      color: #fff3a3;
      border-bottom-color: #7a6500;
    }
  }
  .bar-icon { font-size: 1rem; }
  .bar-msg { flex: 1; }
  .bar-actions { display: flex; gap: 0.4rem; }
  .bar-btn {
    padding: 0.25rem 0.7rem;
    background: transparent;
    border: 1px solid currentColor;
    border-radius: 3px;
    font-size: 0.8rem;
    cursor: pointer;
    color: inherit;
  }
  .bar-btn.primary {
    background: currentColor;
    color: var(--cathaya-bg);
  }

  /* 大文档模式提示条（PRD §8.1）：中性配色，和"外部修改"的警示条区分开 */
  .large-doc-bar {
    flex-shrink: 0;
    display: flex;
    align-items: center;
    gap: 0.8rem;
    padding: 0.5rem 1rem;
    background: var(--cathaya-surface);
    color: var(--cathaya-muted);
    border-bottom: 1px solid var(--cathaya-border);
    font-size: 0.85rem;
  }
  .large-doc-bar .bar-msg { flex: 1; }

  /* 主体 */
  .cathaya-body {
    flex: 1;
    min-height: 0;
    display: flex;
    overflow: hidden;
  }
  .cathaya-content {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    position: relative;
  }

  /* 主内容右下角状态信息 */
  /* 内容区右上角 ⋯ 菜单按钮：半透明悬浮，hover 变实 */
  .content-actions {
    position: absolute;
    top: 0.5rem;
    right: 0.6rem;
    z-index: 20;
  }

  .content-dots {
    width: 28px;
    height: 28px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: var(--cathaya-surface);
    border: 1px solid var(--cathaya-border);
    border-radius: 4px;
    color: var(--cathaya-muted);
    font-size: 1.05rem;
    font-weight: 600;
    line-height: 1;
    cursor: pointer;
    opacity: 0.55;
  }

  .content-dots:hover {
    opacity: 1;
    color: var(--cathaya-fg);
  }

  .content-status {
    position: absolute;
    bottom: 0.5rem;
    right: 1rem;
    display: flex;
    align-items: center;
    gap: 0.4rem;
    font-size: 0.72rem;
    color: var(--cathaya-muted);
    background: var(--cathaya-bg);
    padding: 0.2rem 0.6rem;
    border-radius: 4px;
    opacity: 0.7;
    pointer-events: none;
    z-index: 10;
  }
  .content-status .status-sep { opacity: 0.4; }
  .content-status .status-saving { color: #d97706; }
  .content-status .status-saved { color: var(--cathaya-accent); }
  .content-status .status-error { color: #dc2626; }

  /* 欢迎页 */
  .welcome {
    height: 100%;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .welcome-inner {
    text-align: center;
    max-width: 480px;
  }
  .welcome-brand {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 0.5rem;
  }
  .welcome-logo { font-size: 3rem; }
  .welcome-brand h1 {
    font-size: 2.5rem;
    color: var(--cathaya-accent);
    letter-spacing: -0.02em;
  }
  .welcome-tagline {
    margin-top: 0.5rem;
    color: var(--cathaya-fg);
    font-size: 1.1rem;
  }
  .welcome-hint {
    margin-top: 0.3rem;
    color: var(--cathaya-muted);
    font-size: 0.9rem;
  }
  .welcome-actions {
    margin-top: 2rem;
    display: flex;
    flex-direction: column;
    gap: 0.6rem;
    align-items: center;
  }
  .welcome-btn {
    padding: 0.6rem 1.4rem;
    border: none;
    border-radius: 6px;
    font-size: 0.95rem;
    cursor: pointer;
    min-width: 220px;
    transition: opacity 0.15s;
  }
  .welcome-btn.primary {
    background: var(--cathaya-accent);
    color: white;
  }
  .welcome-btn.secondary {
    background: transparent;
    color: var(--cathaya-fg);
    border: 1px solid var(--cathaya-border);
  }
  .welcome-btn:hover { opacity: 0.85; }
  .welcome-shortcut {
    margin-top: 0.8rem;
    color: var(--cathaya-muted);
    font-size: 0.8rem;
    font-family: "SF Mono", Menlo, monospace;
  }

  /* ===== 通用滚动条自动隐藏 =====
     用法：给滚动容器加 use:autoHideScrollbar，容器默认隐藏滚动条，
     滚动时加 .scrolling 类，停下后自动移除。
     同时支持 WebKit（::-webkit-scrollbar）和 Firefox（scrollbar-color）。 */
  .scrollbar-auto-hide {
    /* Firefox：默认透明（看不见） */
    scrollbar-color: transparent transparent;
    scrollbar-width: auto;
  }
  .scrollbar-auto-hide.scrolling {
    /* Firefox：滚动时给颜色 */
    scrollbar-color: var(--cathaya-border) transparent;
  }
  .scrollbar-auto-hide::-webkit-scrollbar {
    width: 8px;
    height: 8px;
  }
  .scrollbar-auto-hide::-webkit-scrollbar-track {
    background: transparent;
  }
  .scrollbar-auto-hide::-webkit-scrollbar-thumb {
    /* WebKit：默认透明（看不见） */
    background: transparent;
    border-radius: 4px;
  }
  .scrollbar-auto-hide.scrolling::-webkit-scrollbar-thumb {
    /* WebKit：滚动时给颜色 */
    background: var(--cathaya-border);
  }
  .scrollbar-auto-hide.scrolling::-webkit-scrollbar-thumb:hover {
    background: var(--cathaya-muted);
  }

</style>
