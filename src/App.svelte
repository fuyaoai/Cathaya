<script lang="ts">
  import { confirm } from "@tauri-apps/plugin-dialog";
  import { writeText } from "@tauri-apps/plugin-clipboard-manager";
  import { invoke } from "@tauri-apps/api/core";
  import { listen, type UnlistenFn } from "@tauri-apps/api/event";
  import { onMount, onDestroy } from "svelte";
  import { slide } from "svelte/transition";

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
  import OutlinePanel from "./lib/editor/OutlinePanel.svelte";
  import { SEP, type MenuItem } from "./lib/sidebar/menu";
  import { showToast } from "./lib/stores/toast.svelte";
  import { initFileOpen } from "./lib/fileopen";

  // 全局快捷键 / 新建文件 / 导出流程都已抽成独立模块（M2.5 结构清理），
  // App 只负责接线：按钮/命令 → 模块函数，键盘 → shortcuts.ts。
  import { onGlobalKeydown, type ShortcutActions } from "./lib/shortcuts";
  import { createAndOpenNewFile } from "./lib/newFile";
  import { pickAndAddFolder, pickOpenFile } from "./lib/dialogs";
  import {
    exportFlow,
    showExport,
    closeExportDialog,
    beginPrint,
    finishPrint,
  } from "./lib/export/exportFlow.svelte";
  import { zen } from "./lib/stores/zen.svelte";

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
    missingFile,
    LARGE_DOC_THRESHOLD,
  } from "./lib/stores/cathaya.svelte";
  import { sidebar, toggleSidebar, revealInFinder, removeFromRecent } from "./lib/stores/sidebar.svelte";
  import { activeEditor } from "./lib/editor/activeEditor.svelte";
  import { rebuildWikiIndex } from "./lib/wiki/wikiStore.svelte";
  import GraphView from "./lib/wiki/GraphView.svelte";
  import {
    longestParagraphChars,
    autoSplitLongParagraphs,
    MAX_PARA_CHARS,
  } from "./lib/editor/autoSplit";
  import {
    tabs,
    getActiveTab,
    newTab,
    closeTab,
    activateTab,
    openFileInTab,
    hasAnyDirty,
    initTabs,
  } from "./lib/stores/tabs.svelte";
  import { settings, initSettings } from "./lib/stores/settings.svelte";

  // 设置要尽早读，否则顶栏会先按默认值画一帧再跳。
  // 不 await：这里是模块初始化期，await 不了；读完之后 $state 变化会自己重画。
  void initSettings();

  // 会话恢复：还原上次打开的标签；没有可恢复的才建一个空白标签。
  //
  // 不 await：initFileSync 立刻建 $effect，此时 activeId 还是 null，它什么也不加载；
  // initTabs 完成后把 activeId 写回，那个 $effect 会被重新触发，自然把文件载入。
  // 两个异步流程因此不需要互相等。
  void initTabs();

  // currentFile 跟随 activeTab 同步
  initFileSync();

  // 当前激活标签
  let activeTab = $derived(getActiveTab());

  // HTML 文件走只读渲染（HtmlViewer），PDF 走内嵌查看（PdfViewer），
  // 其他走 Markdown 编辑器
  let isHtmlFile = $derived(activeTab?.path ? /\.html?$/i.test(activeTab.path) : false);
  let isPdfFile = $derived(activeTab?.path ? /\.pdf$/i.test(activeTab.path) : false);

  // 顶栏没有「打开」按钮（访达双击就能开，理由见 lib/newFile.ts 顶部注释）；
  // 新建流程（含「未命名.md」挑名与默认存储位置）在 lib/newFile.ts。

  /** ⌘O：选一个文件直接打开 */
  async function openPickedFile() {
    const path = await pickOpenFile();
    if (path) openFileInTab(path);
  }

  // ===== 新建文件 =====
  //
  // 为什么顶栏没有「打开」按钮了：作者的判断是——要打开一个 .md，在访达里
  // 双击就行（Cathaya 已经注册成 .md 的可选打开方式），app 里再放一个入口
  // 是重复的。真正缺的是「新建」。⌘O / 快速打开 ⌘P 仍然保留，只是不占顶栏位置。
  //
  // 新建流程（含「未命名.md」挑名与默认存储位置的首次设置）已抽到 lib/newFile.ts，
  // 这里的 createAndOpenNewFile 是从那里导入的。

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
  //
  // 状态与流程在 lib/export/exportFlow.svelte.ts；App 里只把命令面板/右键
  // 菜单的「导出 PDF…」接到 showExport(activeTab?.path) 上。

  // ===== 内容区右上角 ⋯ 菜单 =====
  //
  // 这个菜单是「文档级功能」的固定入口：作用对象是当前这一篇文档的功能都放这儿
  // （已有：页面内搜索、导出 PDF、访达、复制路径；未来：文档历史版本，见 PRD 附录 C）。
  // 窗口级 / 应用级的东西不放这里——那些在红绿灯旁边的图标行和侧边栏底栏。

  let contentMenu = $state<{ x: number; y: number } | null>(null);

  /** 知识图谱（全屏浮层）。放在这里而不是某个 store：
      它没有跨组件共享的必要，是个纯视图状态。 */
  let showGraph = $state(false);

  // 「新建」的位置选择（2026-12-09 作者要求）：
  // 正在看某个文件夹里的文件时，点顶部 ＋ 会问「在默认位置还是在这个文件夹」；
  // 其余情况（首页、默认目录里的文件）直接建在默认位置，不打扰。
  let newFileMenu = $state<{
    x: number;
    y: number;
    ctxDir: string;
    ctxName: string;
  } | null>(null);

  /** 当前文件所在的目录；和默认保存位置相同、或没有当前文件时返回 null */
  function newFileContextDir(): { dir: string; name: string } | null {
    const path = currentFile.path;
    if (!path) return null;
    const slash = path.lastIndexOf("/");
    if (slash <= 0) return null;
    const dir = path.slice(0, slash);
    if (dir === settings.defaultSaveDir) return null;
    return { dir, name: dir.slice(dir.lastIndexOf("/") + 1) || dir };
  }

  function openNewFileMenu(e: MouseEvent) {
    const ctx = newFileContextDir();
    if (!ctx) {
      void createAndOpenNewFile();
      return;
    }
    newFileMenu = { x: e.clientX, y: e.clientY, ctxDir: ctx.dir, ctxName: ctx.name };
  }

  /**
   * 双链索引：文件夹列表变了、或者刚保存完一个文件，就重扫一次。
   *
   * 全量扫描 825 个文件约 70ms（Rust 侧一次遍历），所以不做增量、
   * 不做缓存——缓存过期比重新扫一遍更难查。
   * 保存后延迟 2.5 秒再扫：连续敲字时每 1.5 秒就保存一次，不能每次都扫。
   */
  let wikiRescanTimer: ReturnType<typeof setTimeout> | null = null;
  $effect(() => {
    const dirs = sidebar.folders.slice();
    if (dirs.length === 0) return;
    void rebuildWikiIndex(dirs);
  });
  $effect(() => {
    if (saveStatus.state !== "saved") return;
    if (sidebar.folders.length === 0) return;
    if (wikiRescanTimer) clearTimeout(wikiRescanTimer);
    wikiRescanTimer = setTimeout(() => {
      void rebuildWikiIndex(sidebar.folders.slice());
    }, 2500);
  });

  /**
   * 失效文件：用户从它切走之后，自动从「最近」里清掉、并关掉那个标签。
   *
   * 学 WPS 的做法——不在打开的那一刻弹错，也不让用户手动去删；
   * 他自己切走就说明对这个文件没兴趣了，这时候清理最不打扰。
   */
  let lastMissingPath: string | null = null;
  $effect(() => {
    const cur = missingFile.path;
    const prev = lastMissingPath;
    lastMissingPath = cur;
    if (prev && cur !== prev) {
      removeFromRecent(prev);
      const stale = tabs.list.find((t) => t.path === prev);
      if (stale && stale.id !== tabs.activeId) void closeTab(stale.id, { flush: false, record: false });
    }
  });

  let newFileMenuItems = $derived<MenuItem[]>(
    newFileMenu
      ? [
          {
            label: "在默认位置新建",
            onClick: () => {
              newFileMenu = null;
              void createAndOpenNewFile();
            },
          },
          {
            label: `在「${newFileMenu.ctxName}」新建`,
            onClick: () => {
              const dir = newFileMenu?.ctxDir;
              newFileMenu = null;
              void createAndOpenNewFile(dir);
            },
          },
        ]
      : [],
  );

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

  // ===== 右侧文档大纲 =====
  //
  // 只在 Markdown 标签里可用（HTML/PDF/欢迎页没有可跳转的标题）。展开状态
  // 只放内存：作者没要求记住，重启默认关——一个默认不出现的面板，不该自己
  // 变成常驻。
  let outlineVisible = $state(false);
  let canShowOutline = $derived(
    Boolean(activeTab?.path) && !isHtmlFile && !isPdfFile && !missingFile.path,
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
      label: outlineVisible ? "隐藏大纲" : "显示大纲",
      disabled: !canShowOutline,
      onClick: () => {
        contentMenu = null;
        outlineVisible = !outlineVisible;
      },
    },
    {
      label: "知识图谱",
      onClick: () => {
        contentMenu = null;
        showGraph = true;
      },
    },
    {
      label: "导出 PDF…",
      disabled: !canExport,
      onClick: () => {
        contentMenu = null;
        showExport(activeTab?.path);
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

  // ===== 全局快捷键接线 =====
  //
  // 快捷键的完整清单和判定逻辑在 lib/shortcuts.ts；这里只提供动作表。
  // 关闭标签的补充逻辑留在这里（要读 activeTab / settings / tabs 三个本地状态）：
  // 单文件模式下没有别的标签可以退回去，关掉就会变成"没有任何标签"这种
  // 死状态（而且那个界面提示按 ⌘T，但 ⌘T 在单文件模式下是关掉的）。
  // 所以这里关完立刻补一个空白标签，语义变成"关闭当前文件"。
  //
  // closeTab 现在是 async（关之前要落盘），补空白标签必须等它 resolve 之后再做：
  // 同步写的话 tabs.list.length 读到的是"还没关掉"的旧长度，补不上。
  async function closeActiveTabAction() {
    if (activeTab) await closeTab(activeTab.id);
    if (!settings.useTabs && tabs.list.length === 0) newTab();
  }

  const shortcutActions: ShortcutActions = {
    settingsOpen: () => settingsVisible,
    setSettingsOpen: (open) => (settingsVisible = open),
    showSettings,
    showQuickOpen,
    showCommandPalette,
    anyOverlayOpen: () =>
      settingsVisible ||
      quickOpenVisible ||
      commandPaletteVisible ||
      exportFlow.visible,
    toggleSidebar,
    newFile: () => {
      // ⌘N 没有鼠标坐标：有上下文文件夹时弹在右上角 ＋ 按钮下方
      const ctx = newFileContextDir();
      if (!ctx) {
        void createAndOpenNewFile();
        return;
      }
      newFileMenu = {
        x: Math.max(8, window.innerWidth - 240),
        y: 56,
        ctxDir: ctx.dir,
        ctxName: ctx.name,
      };
    },
    pickOpenFile: () => void openPickedFile(),
    pickOpenFolder: () => void pickAndAddFolder(),
    save: () => void saveFile(),
    findInDoc: showDocSearch,
    newTab: () => void createAndOpenNewFile(),
    closeActiveTab: () => void closeActiveTabAction(),
  };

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

  /** 交给 window 的稳定引用：注册/移除必须是同一个函数 */
  const onKeydown = (e: KeyboardEvent) => onGlobalKeydown(e, shortcutActions);

  onMount(() => {
    window.addEventListener("keydown", onKeydown);
    window.addEventListener("beforeunload", handleBeforeUnload);
    disposeFileOpen = initFileOpen();
    void (async () => {
      disposeBeforeClose = await listen("cathaya://before-close", () => {
        void handleBeforeClose();
      });
    })();
  });

  onDestroy(() => {
    window.removeEventListener("keydown", onKeydown);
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

  // 最长段落有多少字。超过阈值说明这个文档「没分段」——
  // 那种情况下浏览器要给一个巨型文本节点做换行计算，打字会明显变慢，
  // 提示条要换成对应的说法（并给一个一键分段）。
  let longestPara = $derived(longestParagraphChars(currentFile.content));
  let needsSplit = $derived(longestPara > MAX_PARA_CHARS);

  function handleAutoSplit() {
    const ed = activeEditor.editor;
    if (!ed) return;
    const added = autoSplitLongParagraphs(ed);
    showToast(added > 0 ? `已按句号拆成 ${added + 1} 段` : "没有可拆分的长段落");
    largeDocNotice = false;
  }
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

<main class="cathaya-shell" class:zen={zen.active}>
  <!--
    红绿灯右边的三个图标：折叠 / 搜索 / 新建。

    视觉上它们落在侧边栏卡片顶部的留白里（和红绿灯同一行，都"在框里面"），
    但 DOM 上**故意不在卡片内部**——绝对定位挂在 shell 这一层。
    理由是「折叠按钮的鸡生蛋」：折叠时整张卡片会从 DOM 里消失，
    按钮跟着消失就没有任何地方能把侧边栏叫回来了。
    挂在 shell 上，折叠后红绿灯和这三个按钮原地不动，只是框没了。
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
      onclick={openNewFileMenu}
      title="⌘N 新建 Markdown 文件"
      aria-label="新建"
    >
      <Icon name="file-plus" size={15} />
    </button>
    <button
      class="icon-btn"
      onclick={() => (showGraph = true)}
      title="知识图谱"
      aria-label="知识图谱"
    >
      <Icon name="graph" size={15} />
    </button>
  </div>

  <!-- 主体：侧边栏卡片（顶到窗口最上面）+ 右侧一整列 -->
  <div class="cathaya-body">
    <Sidebar onOpenSettings={showSettings} />

    <div class="cathaya-main">
      <!--
        顶栏：和背景同色、无边框——整个窗口要看起来是"一整块"，
        分层全靠悬浮的侧边栏卡片来表达（作者的要求）。
        这一条同时是窗口拖拽区（data-tauri-drag-region）。

        侧边栏折叠时它变成窗口最左边的东西，得自己给红绿灯 + 三个按钮让位，
        否则文件名会被压在它们底下（.no-sidebar）。
      -->
      <header
        class="cathaya-topbar"
        class:no-sidebar={sidebar.collapsed}
        data-tauri-drag-region
      >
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

      <!--
        ⋯ 菜单。挂在 shell 层而不是内容区里——它要贴在**窗口**右上角，
        和左上角那组按钮对称，并且落在 26px 窗口圆角的弧线内侧。
        （如果留在 .cathaya-content 里，absolute 会相对那个容器，
         纵向就变成"距 tab 栏下方 8px"，不在圆角附近了。）
      -->
      {#if activeTab?.path}
        <div class="content-actions">
          <button
            class="content-dots"
            onclick={openContentMenu}
            title="更多操作"
            aria-label="更多操作"
          >
            <Icon name="dots" size={15} />
          </button>
        </div>
      {/if}

      {#if settings.useTabs}
        <TabBar />
      {/if}

      {#if externalChangeNotice.visible}
        <div class="external-change-bar" role="alert" transition:slide={{ duration: 150 }}>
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
        <div class="large-doc-bar" role="status" transition:slide={{ duration: 150 }}>
          {#if needsSplit}
            <span class="bar-msg">
              这个文档有一段 {longestPara.toLocaleString()} 字没分段，滚动和输入会变慢
            </span>
            <div class="bar-actions">
              <button class="bar-btn primary" onclick={handleAutoSplit}>
                按句号自动分段
              </button>
              <button class="bar-btn" onclick={() => (largeDocNotice = false)}>
                不用
              </button>
            </div>
          {:else}
            <span class="bar-msg">
              大文档（{Math.round(currentFile.content.length / 1000)} 千字）：已关闭代码着色，保证输入不卡
            </span>
            <div class="bar-actions">
              <button class="bar-btn" onclick={() => (largeDocNotice = false)}>
                知道了
              </button>
            </div>
          {/if}
        </div>
      {/if}

      <section class="cathaya-content" class:has-outline={outlineVisible && canShowOutline}>
      {#if missingFile.path}
        <!-- 文件已经被移走/删掉：只留一行灰字，不读内容、不弹红条。
             切走标签时会自动从「最近」里清掉（见下面的 $effect）。 -->
        <div class="file-missing" role="status">
          这个文件已经不在了，可能被移动或删除
        </div>
      {:else if activeTab && (activeTab.path || activeTab.pendingDir)}
        {#if isPdfFile}
          <PdfViewer />
        {:else if isHtmlFile}
          <HtmlViewer />
        {:else}
          <TiptapEditor />
        {/if}
      {:else if activeTab}
        <!-- 真正的空白标签（没有 path 也没有 pendingDir）：欢迎页 -->
        <div class="welcome">
          <div class="welcome-inner">
            <div class="welcome-brand">
              <span class="welcome-logo"><Icon name="tree" size={52} /></span>
              <h1>Cathaya</h1>
            </div>
            <p class="welcome-tagline">极简 Markdown 阅读编辑器</p>
            <p class="welcome-hint">像 Preview.app 看 PDF 那样看 .md</p>
            <div class="welcome-actions">
              <button class="welcome-btn primary" onclick={() => void createAndOpenNewFile()}>
                新建 Markdown 文件
              </button>
              <button class="welcome-btn secondary" onclick={showQuickOpen}>
                快速打开 ⌘P
              </button>
              <button class="welcome-btn secondary" onclick={() => void pickAndAddFolder()}>
                添加文件夹到侧边栏
              </button>
            </div>
            <p class="welcome-shortcut">
              {#if settings.useTabs}
                ⌘N 新建 · ⌘P 搜索 · ⌘T 新标签 · ⌘W 关闭 · ⌘⇧T 重开 · ⌘⇧Z 沉浸 · ⌘1-9 切标签
              {:else}
                ⌘N 新建 · ⌘P 搜索 · ⌘F 页面内查找 · ⌘⇧T 重开 · ⌘⇧Z 沉浸 · ⌘\ 侧边栏 · ⌘, 设置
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

      <!-- 右侧文档大纲。只在 Markdown 标签里出现，不占位、不挡正文 -->
      {#if outlineVisible && canShowOutline}
        <OutlinePanel
          markdown={currentFile.dirty ?? currentFile.content}
          onClose={() => (outlineVisible = false)}
        />
      {/if}

      <!-- 页面内搜索条（⌘F）。贴在 ⋯ 左边，不挡正文 -->
      <DocSearch
        visible={docSearchVisible}
        focusToken={docSearchFocusToken}
        onClose={() => (docSearchVisible = false)}
      />


      <!--
        主内容右下角状态信息。
        2026-12-08 做减法：撤掉常驻的「已保存 · 标签 1/3」。
        理由——自动保存的用户预期是「它自己会存」，常驻一行"已保存"
        除了制造噪音没有别的作用（Typora 在 macOS 上连保存按钮都没有）。
        现在只在两种情况下露头：
          · 有未落盘的改动 → 一个 6px 圆点（很轻，不打扰）
          · 保存失败 → 红字（这个必须一眼看见，不能只靠 toast）
        标签序号也不显示了——标签栏自己就摆在那里。
      -->
      <div class="content-status" class:has-error={saveStatus.state === "error"}>
        {#if saveStatus.state === "error"}
          <span class="status-error">{saveStatusText}</span>
        {:else}
          {#if currentFile.dirtyState || saveStatus.state === "saving"}
            <span class="dirty-dot" title="有未保存的改动"></span>
          {/if}
          <!-- 字符统计走 charCount store：chars = markdown 源码长度，words = 汉字+英文单词+数字 -->
          <span class="status-chars">{charCount.chars} 字 · {charCount.words} 词</span>
        {/if}
      </div>
    </section>
    </div>
  </div>
</main>

<QuickOpen visible={quickOpenVisible} onClose={closeOverlays} />
<CommandPalette
  visible={commandPaletteVisible}
  onClose={closeOverlays}
  onShowQuickOpen={showQuickOpen}
  onShowSettings={showSettings}
  onShowExport={() => showExport(activeTab?.path)}
/>
<SettingsPanel visible={settingsVisible} onClose={() => (settingsVisible = false)} />
<ExportDialog
  visible={exportFlow.visible}
  markdown={exportFlow.markdown}
  filePath={exportFlow.filePath}
  onClose={closeExportDialog}
  onExport={beginPrint}
/>
{#if exportFlow.html}
  <PrintView html={exportFlow.html} onDone={finishPrint} />
{/if}
{#if contentMenu}
  <ContextMenu
    x={contentMenu.x}
    y={contentMenu.y}
    items={contentMenuItems}
    onClose={() => (contentMenu = null)}
  />
{/if}
{#if newFileMenu}
  <ContextMenu
    x={newFileMenu.x}
    y={newFileMenu.y}
    items={newFileMenuItems}
    onClose={() => (newFileMenu = null)}
  />
{/if}
{#if showGraph}
  <GraphView onClose={() => (showGraph = false)} />
{/if}
<ToastHost />

<style>
  /* 文件不存在：一行灰字，不要红条、不要图标、不要按钮。
     作者原话「就一行灰色字提醒就可以了，不用搞得好像很严重」。 */
  .file-missing {
    padding: 2rem 4rem;
    color: var(--cathaya-faint);
    font-size: var(--cathaya-fs-14);
    user-select: none;
  }

  .cathaya-shell {
    display: flex;
    flex-direction: column;
    height: 100vh;
    width: 100vw;
    background: var(--cathaya-bg);
    /* .window-actions 绝对定位挂在这上面 */
    position: relative;
  }

  /* ===== 沉浸模式（Zen，⌘⇧Z / 命令面板）=====
     全屏只剩光标和文字（PRD §3.1.5）：侧边栏/标签栏/状态栏/右上角菜单全部隐藏。
     几个不显然的决定：
     - 红绿灯是系统画的收不掉，编辑器顶部留出它的位置（4.5rem）；
     - 顶栏不隐藏、只缩成一条 14px 的拖拽区——不然沉浸里连窗口都拖不动；
     - 侧边栏用 display:none 而不是真折叠，退出时原样回来，不动用户折叠状态；
     - 警示条（外部修改/大文档）刻意保留：重要的磁盘级提醒不该被沉浸吞掉。 */
  .cathaya-shell.zen .window-actions,
  .cathaya-shell.zen .content-actions,
  .cathaya-shell.zen .content-status,
  .cathaya-shell.zen :global(.tab-bar),
  /* 大纲也收：沉浸里只剩光标和文字，而且 ⋯ 菜单在沉浸里是藏起来的，
     留着面板就成了一个没法关的东西。隐藏不动 outlineVisible 状态，
     退出沉浸原样回来（和侧边栏同一套做法）。 */
  .cathaya-shell.zen :global(.outline-panel) {
    display: none;
  }
  .cathaya-shell.zen :global(.sidebar) {
    display: none;
  }
  .cathaya-shell.zen .cathaya-topbar {
    min-height: 14px;
    padding: 0;
    gap: 0;
  }
  .cathaya-shell.zen .brand,
  .cathaya-shell.zen .file-info,
  .cathaya-shell.zen .topbar-spacer {
    display: none;
  }
  .cathaya-shell.zen .cathaya-main {
    padding-top: 0;
  }
  .cathaya-shell.zen :global(.cathaya-editor) {
    padding-top: 4.5rem;
  }

  /* 顶栏。
     没有 border-bottom、也不用 --cathaya-surface 当底色 ——
     窗口从上到下是同一块 --cathaya-bg，唯一"浮起来"的东西是侧边栏卡片。

     现在它在侧边栏**右边**（不再横跨整个窗口顶部），所以不用给红绿灯让位：
     红绿灯落在侧边栏卡片的顶部留白里。 */
  .cathaya-topbar {
    flex-shrink: 0;
    display: flex;
    align-items: center;
    padding: 0.45rem 1rem;
    background: transparent;
    gap: 0.8rem;
    min-height: var(--cathaya-titlebar-h);
    box-sizing: border-box;
    -webkit-app-region: drag;
    user-select: none;
  }

  /* 侧边栏折叠后顶栏成了最左边的元素，红绿灯 + 三个按钮就压在它身上了，
     这时候才需要让位（宽度 = 红绿灯区 + 三个按钮 + 一点余量）。 */
  .cathaya-topbar.no-sidebar {
    padding-left: 11.2rem;
  }

  /* 红绿灯右边的图标行：折叠 / 搜索 / 新建。
     绝对定位在 shell 左上角，和红绿灯同一行——展开时看起来在侧边栏
     卡片的框里，折叠后卡片没了它还在原地（见 markup 里的注释）。 */
  .window-actions {
    position: absolute;
    top: var(--cathaya-card-gap);
    /* 给 macOS 红绿灯让位：= traffic_lights.rs 的 PAD_X(17) + 三颗按钮铺开
       的宽度(~54) + 14 的呼吸位。改 PAD_X 的话这里要跟着挪。
       竖向不用管：top + height/2 = card-gap + titlebar-h/2 = CENTER_Y，
       和红绿灯自动同一条水平线。 */
    /* PAD_X(21) + 三颗按钮铺开(~54) + 10 的呼吸位 */
    left: 85px;
    height: var(--cathaya-titlebar-h);
    z-index: 30;
    display: flex;
    align-items: center;
    /* 2px：按钮之间要能看出是三个独立的目标，但又不能散开成三块 */
    gap: 2px;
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
    transition:
      background-color var(--cathaya-motion-fast) ease,
      color var(--cathaya-motion-fast) ease,
      transform var(--cathaya-motion-fast) ease;
  }
  .icon-btn:hover {
    color: var(--cathaya-fg);
    background: var(--cathaya-hover);
  }
  .icon-btn:active {
    transform: scale(0.92);
  }

  .brand {
    display: flex;
    align-items: center;
    gap: 0.4rem;
    font-weight: 600;
    color: var(--cathaya-accent);
  }

  .logo { font-size: var(--cathaya-fs-16); }

  .topbar-spacer {
    flex: 1;
  }

  .file-info {
    flex: 1;
    display: flex;
    align-items: baseline;
    gap: 0.6rem;
    font-size: var(--cathaya-fs-13);
    -webkit-app-region: no-drag;
    overflow: hidden;
  }

  .file-name { font-weight: 600; color: var(--cathaya-fg); }
  .file-path {
    color: var(--cathaya-muted);
    font-size: var(--cathaya-fs-13);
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
    font-size: var(--cathaya-fs-13);
  }
  .bar-icon { font-size: var(--cathaya-fs-16); }
  .bar-msg { flex: 1; }
  .bar-actions { display: flex; gap: 0.4rem; }
  .bar-btn {
    padding: 0.25rem 0.7rem;
    background: transparent;
    border: 1px solid currentColor;
    border-radius: 3px;
    font-size: var(--cathaya-fs-13);
    cursor: pointer;
    color: inherit;
    transition: background-color var(--cathaya-motion-fast) ease;
  }
  .bar-btn:hover {
    /* 两个警示条的底色一深一浅，用中性半透明叠一层在两边都成立 */
    background: rgba(127, 127, 127, 0.15);
  }
  .bar-btn.primary {
    background: currentColor;
    color: var(--cathaya-bg);
  }
  .bar-btn.primary:hover {
    filter: brightness(1.06);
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
    font-size: var(--cathaya-fs-13);
  }
  .large-doc-bar .bar-msg { flex: 1; }

  /* 主体 */
  .cathaya-body {
    flex: 1;
    min-height: 0;
    display: flex;
    overflow: hidden;
  }
  /* 侧边栏右边的一整列：顶栏 / 标签栏 / 提示条 / 内容区。
     padding-top 和卡片的上边距一样，这样顶栏文字和卡片顶部留白在同一条线上。 */
  .cathaya-main {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    overflow: hidden;
    padding-top: var(--cathaya-card-gap);
  }
  .cathaya-content {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    position: relative;
  }

  /* 只有大纲面板在场时才把内容区改成 flex 行（正文让出 220px）。
     默认保持块级布局不动：欢迎页 / HTML / PDF 的根节点都是块级满宽，
     无端改成 flex 子项会让它们缩到内容宽。 */
  .cathaya-content.has-outline {
    display: flex;
  }

  /* 正文让位时 flex 子项的 min-width 默认是 auto，长代码行会把面板挤出窗口 */
  :global(.cathaya-content.has-outline .cathaya-editor) {
    min-width: 0;
  }

  /* 内容区右上角 ⋯ 菜单按钮：无边框，hover 才显形 */
  /* 内容区右上角的 ⋯。
     位置：距窗口上/右各 8px —— 和侧栏卡片的 card-gap 同一个数，
     所以它落在 26px 窗口圆角的弧线内侧，而不是顶在角上。
     （同心圆角：元素到边缘的距离相等，视觉上才是"一套东西"。） */
  .content-actions {
    position: absolute;
    top: 8px;
    right: 8px;
    /* 顶栏是窗口拖拽区（-webkit-app-region: drag），按钮必须显式排除，
       否则按下去是拖窗口，点不开菜单 */
    -webkit-app-region: no-drag;
    z-index: 20;
  }

  /* 圆形外框，和左下角的设置按钮同一套语言：
     裸图标浮在角上会显得没着落，一圈描边把它钉住。 */
  .content-dots {
    width: 30px;
    height: 30px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: none;
    border: 1px solid var(--cathaya-border);
    border-radius: 50%;
    color: var(--cathaya-muted);
    cursor: pointer;
    transition:
      background-color var(--cathaya-motion-fast) ease,
      color var(--cathaya-motion-fast) ease,
      border-color var(--cathaya-motion-fast) ease;
  }

  .content-dots:hover {
    color: var(--cathaya-fg);
    background: var(--cathaya-hover);
    border-color: var(--cathaya-muted);
  }

  .content-dots:active {
    background: var(--cathaya-selection);
  }

  .content-status {
    position: absolute;
    bottom: 0.5rem;
    right: 1rem;
    display: flex;
    align-items: center;
    gap: 0.35rem;
    font-size: var(--cathaya-fs-11);
    color: var(--cathaya-muted);
    background: var(--cathaya-bg);
    padding: 0.2rem 0.5rem;
    border-radius: 5px;
    pointer-events: none;
    z-index: 10;
  }

  /* 有改动时的圆点：6px，比文字更轻，不会把注意力从正文抢走 */
  .content-status .dirty-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--cathaya-warning);
    flex-shrink: 0;
  }

  /* 出错时不压暗——错误要能一眼看到 */
  .content-status.has-error {
    color: var(--cathaya-danger);
  }

  .content-status .status-error {
    /* 出错是状态栏里唯一需要"被看见"的状态 */
    color: var(--cathaya-danger);
    font-weight: 600;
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
    font-size: var(--cathaya-fs-16);
  }
  .welcome-hint {
    margin-top: 0.3rem;
    color: var(--cathaya-muted);
    font-size: var(--cathaya-fs-15);
  }
  .welcome-actions {
    margin-top: 2rem;
    display: flex;
    flex-direction: column;
    gap: 0.6rem;
    align-items: center;
  }
  /* 主按钮手感（M2.5）：hover 是"同色系加深 + 轻微上浮"，不再是 opacity 渐隐
     （透明度变化看起来像按钮坏了）；active 压回原位并再深一档。 */
  .welcome-btn {
    padding: 0.6rem 1.4rem;
    border: none;
    border-radius: 6px;
    font-size: var(--cathaya-fs-15);
    cursor: pointer;
    min-width: 220px;
    transition:
      background-color var(--cathaya-motion-base) var(--cathaya-motion-ease),
      box-shadow var(--cathaya-motion-base) var(--cathaya-motion-ease),
      transform var(--cathaya-motion-fast) var(--cathaya-motion-ease),
      border-color var(--cathaya-motion-base) ease;
  }
  .welcome-btn.primary {
    background: var(--cathaya-accent-fill);
    color: white;
    font-weight: 500;
    box-shadow: 0 1px 2px rgba(0, 0, 0, 0.1);
  }
  .welcome-btn.primary:hover {
    background: color-mix(in srgb, var(--cathaya-accent-fill) 90%, #000);
    box-shadow: 0 3px 10px rgba(0, 0, 0, 0.16);
    transform: translateY(-1px);
  }
  .welcome-btn.primary:active {
    background: color-mix(in srgb, var(--cathaya-accent-fill) 82%, #000);
    box-shadow: 0 1px 2px rgba(0, 0, 0, 0.1);
    transform: translateY(0);
  }
  .welcome-btn.secondary {
    background: transparent;
    color: var(--cathaya-fg);
    border: 1px solid var(--cathaya-border);
  }
  .welcome-btn.secondary:hover {
    background: var(--cathaya-hover);
    border-color: var(--cathaya-muted);
  }
  .welcome-btn.secondary:active {
    transform: translateY(0.5px);
  }
  .welcome-shortcut {
    margin-top: 0.8rem;
    color: var(--cathaya-muted);
    font-size: var(--cathaya-fs-13);
    font-family: "SF Mono", Menlo, monospace;
  }

  /* ===== 滚动条自动隐藏的样式在 global.css（作用域原因，见那边的注释） ===== */

</style>
