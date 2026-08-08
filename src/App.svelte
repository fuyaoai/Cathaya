<script lang="ts">
  import { open } from "@tauri-apps/plugin-dialog";
  import { onMount, onDestroy } from "svelte";

  import TiptapEditor from "./lib/editor/TiptapEditor.svelte";
  import Sidebar from "./lib/sidebar/Sidebar.svelte";
  import TabBar from "./lib/tabs/TabBar.svelte";
  import QuickOpen from "./lib/search/QuickOpen.svelte";
  import CommandPalette from "./lib/search/CommandPalette.svelte";
  import ToastHost from "./lib/sidebar/ToastHost.svelte";
  import SettingsPanel from "./lib/settings/SettingsPanel.svelte";
  import { initFileOpen } from "./lib/fileopen";

  import {
    currentFile,
    saveStatus,
    saveFile,
    cleanup,
    reloadFromDisk,
    keepLocalAndOverwriteDisk,
    externalChangeNotice,
    initFileSync,
  } from "./lib/stores/cathaya.svelte";
  import {
    toggleSidebar,
    sidebar,
    addFolder,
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

  // 顶栏"打开 .md"按钮
  async function pickAndOpenFile() {
    const selected = await open({
      multiple: false,
      filters: [{ name: "Markdown", extensions: ["md", "markdown", "mdx"] }],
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
      addFolder(selected);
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

  onMount(() => {
    window.addEventListener("keydown", handleKeydown);
    window.addEventListener("beforeunload", handleBeforeUnload);
    disposeFileOpen = initFileOpen();
  });

  onDestroy(() => {
    window.removeEventListener("keydown", handleKeydown);
    window.removeEventListener("beforeunload", handleBeforeUnload);
    disposeFileOpen?.();
    cleanup();
  });

  let saveStatusText = $derived(
    saveStatus.state === "saving"
      ? "正在保存…"
      : saveStatus.state === "saved"
        ? "已保存"
        : saveStatus.state === "error"
          ? saveStatus.message
          : currentFile.dirty !== null
            ? "未保存"
            : "已同步",
  );

  let currentFileName = $derived(activeTab?.title || null);
  let currentDir = $derived(
    currentFile.path
      ? currentFile.path.substring(0, currentFile.path.lastIndexOf("/"))
      : null,
  );
</script>

<main class="cathaya-shell">
  <header class="cathaya-topbar">
    {#if settings.showBrand}
      <div class="brand">
        <span class="logo">🌲</span>
        <span class="brand-name">Cathaya</span>
      </div>
    {/if}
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
      <!-- file-info 原本靠 flex:1 把右侧按钮推到最右边。
           藏掉它就得有东西顶这个位置，否则按钮会跑到左边贴着品牌。 -->
      <div class="topbar-spacer"></div>
    {/if}
    <div class="actions">
      <button class="icon-btn" onclick={toggleSidebar} title="⌘\ 折叠/展开侧边栏">
        {sidebar.collapsed ? "›" : "‹"}
      </button>
      <button class="ghost-btn" onclick={showQuickOpen} title="⌘P 快速打开">
        🔍
      </button>
      <button class="ghost-btn" onclick={showSettings} title="⌘, 设置">
        ⚙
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
      <span class="bar-icon">⚠️</span>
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

  <div class="cathaya-body">
    <Sidebar />

    <section class="cathaya-content">
      {#if activeTab && activeTab.path}
        <TiptapEditor />
      {:else if activeTab && !activeTab.path}
        <!-- 空白标签 -->
        <div class="welcome">
          <div class="welcome-inner">
            <div class="welcome-brand">
              <span class="welcome-logo">🌲</span>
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
    </section>
  </div>

  <footer class="cathaya-statusbar">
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
    <span class="status-chars">{currentFile.content.length} 字符</span>
  </footer>
</main>

<QuickOpen visible={quickOpenVisible} onClose={closeOverlays} />
<CommandPalette
  visible={commandPaletteVisible}
  onClose={closeOverlays}
  onShowQuickOpen={showQuickOpen}
  onShowSettings={showSettings}
/>
<SettingsPanel visible={settingsVisible} onClose={() => (settingsVisible = false)} />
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
    padding-left: 5rem;
    -webkit-app-region: drag;
    user-select: none;
  }

  .brand {
    display: flex;
    align-items: center;
    gap: 0.4rem;
    font-weight: 600;
    color: var(--cathaya-accent);
  }

  .logo { font-size: 1.1rem; }
  .brand-name { font-size: 0.95rem; }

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

  .icon-btn, .ghost-btn {
    background: none;
    border: 1px solid var(--cathaya-border);
    border-radius: 4px;
    height: 28px;
    cursor: pointer;
    color: var(--cathaya-muted);
    line-height: 1;
  }
  .icon-btn { width: 28px; font-size: 1.2rem; }
  .ghost-btn { width: 36px; font-size: 1rem; padding: 0 0.5rem; }
  .icon-btn:hover, .ghost-btn:hover {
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
  }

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

  /* 状态栏 */
  .cathaya-statusbar {
    flex-shrink: 0;
    display: flex;
    align-items: center;
    gap: 0.6rem;
    padding: 0.3rem 1rem 0.3rem 5rem;
    border-top: 1px solid var(--cathaya-border);
    background: var(--cathaya-surface);
    font-size: 0.75rem;
    color: var(--cathaya-muted);
    -webkit-app-region: no-drag;
  }
  .status-sep { opacity: 0.4; }
  .status-saving { color: #d97706; }
  .status-saved { color: var(--cathaya-accent); }
  .status-error { color: #dc2626; }
</style>
