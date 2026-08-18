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
  import Icon from "./lib/ui/Icon.svelte";
  import ContextMenu from "./lib/sidebar/ContextMenu.svelte";
  import DocSearch from "./lib/search/DocSearch.svelte";
  import { SEP, type MenuItem } from "./lib/sidebar/menu";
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
    addFolder,
    revealInFinder,
    createNewFile,
    listDir,
    baseName,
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
  import { settings, initSettings, setSetting } from "./lib/stores/settings.svelte";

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

  // ===== 新建文件 =====
  //
  // 为什么顶栏没有「打开」按钮了：老大的判断是——要打开一个 .md，在访达里
  // 双击就行（Cathaya 已经注册成 .md 的可选打开方式），app 里再放一个入口
  // 是重复的。真正缺的是「新建」。⌘O / 快速打开 ⌘P 仍然保留，只是不占顶栏位置。
  //
  // 新建的摩擦点在「存哪」。每次弹保存对话框太烦，所以引入
  // settings.defaultSaveDir：设过一次之后，点新建 = 直接在那个文件夹里
  // 建一个「未命名.md」并打开，零对话框。第一次点（还没设过）才让选一次文件夹，
  // 并把它记成默认值——而不是报错说"你得先去设置里配一下"。

  /** 在 dir 里找一个没被占用的「未命名.md」/「未命名 2.md」… */
  async function freeUntitledName(dir: string): Promise<string> {
    // create_file 遇到同名会直接报错（不覆盖，见 lib.rs create_file_inner），
    // 所以这里先读一遍目录挑好名字，而不是靠 try/catch 试错。
    let taken = new Set<string>();
    try {
      const listing = await listDir(dir, true);
      taken = new Set(listing.entries.map((e) => e.name));
    } catch {
      // 目录读不了就直接用基础名，让 create_file 去报真正的错
    }
    if (!taken.has("未命名.md")) return "未命名.md";
    for (let i = 2; i < 1000; i += 1) {
      const name = `未命名 ${i}.md`;
      if (!taken.has(name)) return name;
    }
    // 一个目录里 1000 个未命名文件属于不该发生的情况，用时间戳兜底
    return `未命名 ${Date.now()}.md`;
  }

  async function createAndOpenNewFile() {
    let dir = settings.defaultSaveDir;

    if (!dir) {
      const picked = await open({
        directory: true,
        multiple: false,
        title: "选择新建文件的默认存储位置",
      });
      if (typeof picked !== "string") return; // 用户取消，什么都不做
      dir = picked;
      setSetting("defaultSaveDir", dir);
      showToast(`默认存储位置已设为「${baseName(dir)}」，以后新建直接存这里`);
    }

    try {
      const path = await createNewFile(dir, await freeUntitledName(dir));
      await openFileInTab(path);
    } catch (e) {
      // 最常见的原因是默认目录被删/改名了。提示里点明这一点，
      // 否则用户只会看到一句"新建失败"不知道该去哪改。
      showToast(`新建失败：${e}。可在设置里改默认存储位置`);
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
  // 导出内容 + 路径（传给预览弹窗；打印时用编辑器最新内容）
  let exportMarkdown = $state("");
  let exportFilePath = $state("");

  function showExport() {
    // 只对 Markdown 文件开放导出
    if (!activeTab?.path || /\.(html?|htm|pdf)$/i.test(activeTab.path)) {
      showToast("导出 PDF 仅支持 Markdown 文件");
      return;
    }
    // 用编辑器最新内容（防抖窗口里的几键不丢），预览弹窗自己解析 front matter
    exportMarkdown = getEditorContent() ?? currentFile.content;
    exportFilePath = currentFile.path ?? "";
    exportVisible = true;
  }

  function handleExport(html: string) {
    exportVisible = false;
    exportHtml = html;
  }

  // ===== 内容区右上角 ⋯ 菜单 =====
  //
  // 这个菜单是「文档级功能」的固定入口：作用对象是当前这一篇文档的功能都放这儿
  // （已有：页面内搜索、导出 PDF、访达、复制路径；未来：文档历史版本，见 PRD 附录 C）。
  // 窗口级 / 应用级的东西不放这里——那些在红绿灯旁边的图标行和侧边栏底栏。

  let contentMenu = $state<{ x: number; y: number } | null>(null);

  // 页面内搜索只在 Markdown 编辑器里有效：HTML 走 iframe、PDF 走内嵌查看器，
  // 都不是我们能挂 ProseMirror Decoration 的地方（它们各自有原生查找）。
  let canFindInDoc = $derived(!!activeTab?.path && !isHtmlFile && !isPdfFile);
  let docSearchVisible = $state(false);
  // 每次按 ⌘F 自增。搜索条已经开着时 visible 不变，只靠这个计数器
  // 通知它「重新聚焦 + 全选输入框」（macOS 里 ⌘F 再按一次就是这个行为）。
  let docSearchFocusToken = $state(0);

  function showDocSearch() {
    if (!canFindInDoc) {
      showToast("页面内查找仅支持 Markdown 文件");
      return;
    }
    docSearchVisible = true;
    docSearchFocusToken += 1;
  }

  // 只有 Markdown 能导出 PDF（HTML/PDF 是查看类文件）
  let canExport = $derived(
    activeTab?.path ? !/\.(html?|htm|pdf)$/i.test(activeTab.path) : false,
  );

  let contentMenuItems = $derived<MenuItem[]>([
    {
      label: "在本文中查找…",
      shortcut: "⌘F",
      disabled: !canFindInDoc,
      onClick: () => {
        contentMenu = null;
        showDocSearch();
      },
    },
    {
      label: "导出 PDF…",
      disabled: !canExport,
      onClick: () => {
        contentMenu = null;
        showExport();
      },
    },
    SEP,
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

    // ⌘N 新建文件（存到 settings.defaultSaveDir）
    if (cmd && e.key === "n" && !e.shiftKey) {
      e.preventDefault();
      void createAndOpenNewFile();
      return;
    }

    // ⌘F 页面内查找。
    // 搜索条开着时再按一次不是关掉，而是重新聚焦+全选输入框
    // （macOS 的通用行为，方便直接改关键词）——那个逻辑在 DocSearch 里，
    // 这里只负责把 visible 置真并让它的 $effect 重跑。
    if (cmd && e.key === "f" && !e.shiftKey) {
      e.preventDefault();
      showDocSearch();
      return;
    }

    // ⌘O 打开文件。
    // 顶栏已经没有「打开」按钮了（访达双击就能开），但快捷键留着——
    // 键盘用户的肌肉记忆不该被 UI 精简顺手砍掉。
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
  <!--
    顶栏：和背景同色、无边框——整个窗口要看起来是"一整块"，
    分层全靠悬浮的侧边栏卡片来表达（老大的要求）。
    这一条同时是窗口拖拽区（data-tauri-drag-region）。
  -->
  <header class="cathaya-topbar" data-tauri-drag-region>
    <!--
      红绿灯右边的三个图标：折叠 / 搜索 / 新建。
      为什么放在这里而不是侧边栏卡片内部：折叠按钮一旦跟着侧边栏消失，
      就没有地方能把侧边栏叫回来了。所以这三个常驻在窗口这一层。
    -->
    <div class="window-actions">
      <button
        class="icon-btn"
        onclick={toggleSidebar}
        title="⌘\ 折叠/展开侧边栏"
        aria-label="折叠或展开侧边栏"
      >
        <Icon name="sidebar" size={15} />
      </button>
      <button
        class="icon-btn"
        onclick={showQuickOpen}
        title="⌘P 快速打开"
        aria-label="快速打开"
      >
        <Icon name="search" size={15} />
      </button>
      <button
        class="icon-btn"
        onclick={createAndOpenNewFile}
        title="⌘N 新建 Markdown 文件"
        aria-label="新建"
      >
        <Icon name="file-plus" size={15} />
      </button>
    </div>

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
    <Sidebar onOpenSettings={showSettings} />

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
              <button class="welcome-btn primary" onclick={createAndOpenNewFile}>
                新建 Markdown 文件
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
                ⌘N 新建 · ⌘P 搜索 · ⌘T 新标签 · ⌘W 关闭 · ⌘1-9 切标签
              {:else}
                ⌘N 新建 · ⌘P 搜索 · ⌘F 页面内查找 · ⌘\ 侧边栏 · ⌘, 设置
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

      <!-- 页面内搜索条（⌘F）。贴在 ⋯ 左边，不挡正文 -->
      <DocSearch
        visible={docSearchVisible}
        focusToken={docSearchFocusToken}
        onClose={() => (docSearchVisible = false)}
      />

      <!-- 内容区右上角 ⋯ 菜单：文档级功能都收在这里 -->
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
  markdown={exportMarkdown}
  filePath={exportFilePath}
  onClose={() => (exportVisible = false)}
  onExport={handleExport}
/>
{#if exportHtml}
  <PrintView
    html={exportHtml}
    onDone={() => {
      exportHtml = null;
      showToast("导出流程已结束：如已在打印面板选择「存储为 PDF」，文件即保存成功");
    }}
  />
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

  /* 顶栏。
     没有 border-bottom、也不用 --cathaya-surface 当底色 ——
     窗口从上到下是同一块 --cathaya-bg，唯一"浮起来"的东西是侧边栏卡片。 */
  .cathaya-topbar {
    flex-shrink: 0;
    display: flex;
    align-items: center;
    padding: 0.45rem 1rem;
    background: transparent;
    gap: 0.8rem;
    padding-left: 5.2rem; /* 给 macOS 红绿灯按钮让位 */
    -webkit-app-region: drag;
    user-select: none;
  }

  /* 红绿灯右边的图标行：折叠 / 搜索 / 新建 */
  .window-actions {
    flex-shrink: 0;
    display: flex;
    align-items: center;
    gap: 0.1rem;
    -webkit-app-region: no-drag;
  }

  /* 无边框幽灵按钮。顶栏不能有框线（会重新引入"分割"的观感），
     所以可点性靠 hover 的浅底色表达。 */
  .icon-btn {
    width: 28px;
    height: 26px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: none;
    border: none;
    border-radius: 6px;
    cursor: pointer;
    color: var(--cathaya-muted);
    -webkit-app-region: no-drag;
  }
  .icon-btn:hover {
    color: var(--cathaya-fg);
    background: var(--cathaya-hover);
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

  /* 外部修改浮条。颜色走 --cathaya-warn-*，暗色由 <html data-theme> 切，
     不能用 @media (prefers-color-scheme) —— 那会无视用户手选的亮/暗模式。 */
  .external-change-bar {
    flex-shrink: 0;
    display: flex;
    align-items: center;
    gap: 0.8rem;
    padding: 0.6rem 1rem;
    background: var(--cathaya-warn-bg);
    color: var(--cathaya-warn-fg);
    font-size: 0.85rem;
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

  /* 大文档模式提示条（PRD §8.1）：中性配色，和"外部修改"的警示条区分开。
     同样不画边框线，靠背景色块本身分隔。 */
  .large-doc-bar {
    flex-shrink: 0;
    display: flex;
    align-items: center;
    gap: 0.8rem;
    padding: 0.5rem 1rem;
    background: var(--cathaya-hover);
    color: var(--cathaya-muted);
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

  /* 内容区右上角 ⋯ 菜单按钮：无边框，hover 才显形 */
  .content-actions {
    position: absolute;
    top: 0.5rem;
    right: 0.6rem;
    z-index: 20;
  }

  .content-dots {
    width: 28px;
    height: 26px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: none;
    border: none;
    border-radius: 6px;
    color: var(--cathaya-muted);
    font-size: 1.05rem;
    font-weight: 600;
    line-height: 1;
    cursor: pointer;
    opacity: 0.6;
  }

  .content-dots:hover {
    opacity: 1;
    color: var(--cathaya-fg);
    background: var(--cathaya-hover);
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
