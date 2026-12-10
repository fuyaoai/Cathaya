<!--
  Sidebar.svelte
  两个区域：上「最近」、下「文件夹」。

  布局（PRD 决策 D3，用户明确否掉了「三态互斥」方案）：
    - 两个区**各自独立**折叠，「两个都折叠」是合法状态，不是 bug
    - 都展开时中间有可拖拽分隔线，比例存 ui.json 的 splitRatio，默认 40/60
    - 只剩一个展开时，它吃满剩余空间，分隔线隐藏（没东西可分）
    - 这一切和 ⌘\（整条侧边栏收掉）正交
-->
<script lang="ts">
  import { onMount, onDestroy, untrack } from "svelte";
  import { writeText } from "@tauri-apps/plugin-clipboard-manager";
  import { pickAndAddFolder } from "../dialogs";
  import { autoHideScrollbar } from "../actions/scrollbarAutoHide";

  import {
    sidebar,
    initSidebar,
    addFolder,
    clearRecent,
    removeFromRecent,
    revealInFinder,
    togglePinned,
    toggleRecentSection,
    toggleFoldersSection,
    setSplitRatio,
    commitSplitRatio,
    setSidebarWidth,
    commitSidebarWidth,
    baseName,
  } from "../stores/sidebar.svelte";
  import { showToast } from "../stores/toast.svelte";
  import { currentFile } from "../stores/cathaya.svelte";
  import { openFileInTab, newTab } from "../stores/tabs.svelte";
  import {
    previewOrFetch,
    formatMtime,
  } from "../stores/recentPreview.svelte";
  import { settings, setSetting, type ThemeMode } from "../stores/settings.svelte";
  import {
    selection,
    toggleSelect,
    rangeSelect,
    selectAll,
    clearSelection,
    isSelected,
    setActiveRegion,
    setMode,
    setSidebarFocused,
    checkboxToggle,
  } from "../stores/selection.svelte";
  import FolderTree from "./FolderTree.svelte";
  import ContextMenu from "./ContextMenu.svelte";
  import InlineInput from "./InlineInput.svelte";
  import VirtualList from "./VirtualList.svelte";
  import Icon from "../ui/Icon.svelte";
  import { SEP, type MenuItem } from "./menu";
  import { doCopy, doDeletePermanently, doMoveTo, doRename, doTrash } from "./fileops";
  import { recentBulkMenu, foldersBulkMenu } from "./BulkMenu";

  // 底栏左边那个齿轮要唤起设置面板，而面板的开关状态住在 App.svelte
  // （和 ⌘, / 命令面板共用一个），所以这里只往上抛一个回调，不自己存状态。
  let { onOpenSettings }: { onOpenSettings: () => void } = $props();

  /**
   * 版本号显示在设置按钮旁边。
   *
   * 来源是 Tauri 的 getVersion()（读 tauri.conf.json 里编译进去的版本），
   * 不是 package.json —— 那样两边会漂移。读不到就留空，不显示假的。
   */
  let appVersion = $state("");

  /** 底栏右边的外观三格。as const 让 icon 推断成字面量类型，能直接喂给 Icon */
  const themeOptions = [
    { mode: "light", icon: "sun", title: "亮色" },
    { mode: "dark", icon: "moon", title: "暗色" },
    { mode: "system", icon: "monitor", title: "跟随系统" },
  ] as const satisfies readonly { mode: ThemeMode; icon: string; title: string }[];

  onMount(() => {
    initSidebar();
    window.addEventListener("keydown", onSidebarKeydown);
    // 版本号从 Tauri 取（读的是编译进二进制的 tauri.conf.json），
    // 不读 package.json——那样两边版本号会各说各话。
    void import("@tauri-apps/api/app")
      .then((m) => m.getVersion())
      .then((v) => (appVersion = v))
      .catch(() => {
        /* 浏览器里跑（测试/预览）没有 Tauri，留空即可 */
      });
  });

  onDestroy(() => {
    window.removeEventListener("keydown", onSidebarKeydown);
  });

  function onSidebarFocusIn() {
    setSidebarFocused(true);
  }

  function onSidebarFocusOut() {
    // 延迟检查，让新的焦点先落定
    setTimeout(() => {
      const sidebarEl = bodyEl?.closest(".sidebar");
      const active = document.activeElement;
      if (!sidebarEl || !active || !sidebarEl.contains(active)) {
        setSidebarFocused(false);
      }
    }, 0);
  }

  // 卡片高度：标题 1 行 + 摘要 2 行 + 时间 1 行 + 内边距。
  // 必须和下方 .recent-card 的实际高度一致（VirtualList 是定高行模型），改一起改。
  const RECENT_CARD_HEIGHT = 86;

  // 最近卡片的摘要**按需**读取：渲染到哪一条才读哪一条（见 previewOrFetch）。
  // 以前是启动时无条件预取前 30 条 —— 30 次整文件 IPC 只为 110 字的摘要，
  // 冷启动白等；而且列表往下滚的那部分用户可能根本不看。

  // 都展开才需要分隔线
  let bothExpanded = $derived(!sidebar.recentCollapsed && !sidebar.foldersCollapsed);

  // sidebarFocused 存在 selection store 里，FolderTree 也要用

  // ===== 分隔线拖拽 =====

  let bodyEl = $state<HTMLDivElement | null>(null);
  let dragging = $state(false);

  // 拖到快贴边时，与其留一条 2px 高的可怜列表，不如直接折叠掉那个区
  const SNAP_LOW = 0.08;
  const SNAP_HIGH = 0.92;

  function startDrag(e: PointerEvent) {
    if (!bodyEl) return;
    e.preventDefault();
    dragging = true;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  }

  function onDrag(e: PointerEvent) {
    if (!dragging || !bodyEl) return;
    const rect = bodyEl.getBoundingClientRect();
    if (rect.height <= 0) return;
    const raw = (e.clientY - rect.top) / rect.height;

    if (raw < SNAP_LOW) {
      sidebar.recentCollapsed = true;
      endDrag(e);
      return;
    }
    if (raw > SNAP_HIGH) {
      sidebar.foldersCollapsed = true;
      endDrag(e);
      return;
    }
    setSplitRatio(raw);
  }

  function endDrag(e: PointerEvent) {
    if (!dragging) return;
    dragging = false;
    try {
      (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
    } catch {
      // 已经释放过了，无所谓
    }
    commitSplitRatio();
  }

  /** 双击分隔线复位到 40/60，这是 macOS 里分隔条的通用手势 */
  function resetSplit() {
    setSplitRatio(0.4);
    commitSplitRatio();
  }

  // ===== 侧边栏宽度拖拽 =====
  //
  // 跟分隔线同一套：pointer capture，拖动中只改内存（不落盘），
  // 松手才 commit 一次。宽度 = 鼠标 x 坐标（侧边栏贴窗口左缘）。
  let widthDragging = $state(false);

  function startWidthDrag(e: PointerEvent) {
    e.preventDefault();
    widthDragging = true;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  }

  function onWidthDrag(e: PointerEvent) {
    if (!widthDragging) return;
    setSidebarWidth(e.clientX);
  }

  function endWidthDrag(e: PointerEvent) {
    if (!widthDragging) return;
    widthDragging = false;
    try {
      (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
    } catch {
      // 已经释放过了，无所谓
    }
    commitSidebarWidth();
  }

  // ===== 区域标题的 ⋯ 菜单 =====

  let menu = $state<{ visible: boolean; x: number; y: number; items: MenuItem[] }>({
    visible: false,
    x: 0,
    y: 0,
    items: [],
  });

  function openMenuAt(x: number, y: number, items: MenuItem[]) {
    menu = { visible: true, x, y, items };
  }

  function openMenuFromEvent(e: MouseEvent, items: MenuItem[]) {
    e.preventDefault();
    e.stopPropagation();
    openMenuAt(e.clientX, e.clientY, items);
  }

  /** ⋯ 按钮的菜单要贴着按钮弹，不是贴着鼠标 */
  function openMenuUnderButton(e: MouseEvent, items: MenuItem[]) {
    e.stopPropagation();
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    openMenuAt(r.left, r.bottom + 4, items);
  }

  function closeMenu() {
    menu.visible = false;
  }

  const soon = (what: string) => () => showToast(`${what}：即将支持`);

  function recentSectionMenu(e: MouseEvent) {
    openMenuUnderButton(e, [
      { label: "批量管理…", onClick: () => setMode("recent", true) },
      SEP,
      {
        label: "清空最近列表",
        danger: true,
        disabled: sidebar.recent.filter((r) => !r.pinned).length === 0,
        onClick: clearRecent,
      },
    ]);
  }

  function foldersSectionMenu(e: MouseEvent) {
    openMenuUnderButton(e, [
      { label: "导入文件夹…", shortcut: "⌘⇧O", onClick: () => void pickAndAddFolder() },
      { label: "批量管理…", onClick: () => setMode("folders", true) },
    ]);
  }

  // ===== 最近列表的单项右键 =====

  let renamingPath = $state<string | null>(null);

  function recentItemMenu(e: MouseEvent, path: string) {
    // 命中已选项且本区有选中时出批量菜单
    if (selection.recent.selected.size > 0 && selection.recent.selected.has(path)) {
      openMenuFromEvent(e, recentBulkMenu());
      return;
    }
    // 否则清空选中，出单条菜单
    clearSelection("recent");
    const pinned = sidebar.recent.find((r) => r.path === path)?.pinned ?? false;
    openMenuFromEvent(e, [
      { label: "打开", onClick: () => openFileInTab(path) },
      // 单文件模式下不列这一项，理由同 FolderTree
      ...(settings.useTabs
        ? [
            {
              label: "在新标签页打开",
              shortcut: "⌘T",
              onClick: () => {
                newTab(path);
              },
            } satisfies MenuItem,
          ]
        : []),
      // D2：留占位不留功能，用户要的是心智完整
      { label: "在新窗口打开", shortcut: "⌘⇧N", onClick: soon("多窗口") },
      SEP,
      { label: "移动到…", onClick: () => void handleMove(path) },
      { label: "创建副本", onClick: () => void doCopy(path) },
      { label: pinned ? "取消置顶" : "置顶", onClick: () => togglePinned(path) },
      { label: "重命名", shortcut: "↩", onClick: () => (renamingPath = path) },
      SEP,
      { label: "在访达中显示", onClick: () => void revealInFinder(path) },
      { label: "复制路径", onClick: () => void writeText(path) },
      SEP,
      {
        // 「在列表中移除」和「删除文件」是两个概念——这是用户原话里强调的区分
        label: "从最近列表移除",
        shortcut: "⌫",
        onClick: () => removeFromRecent(path),
      },
      {
        label: "移到废纸篓",
        shortcut: "⌘⌫",
        danger: true,
        onClick: () => void doTrash(path),
        alt: {
          label: "永久删除",
          shortcut: "⌘⇧⌫",
          danger: true,
          onClick: () => void doDeletePermanently(path),
        },
      },
    ]);
  }

  async function handleMove(path: string) {
    await doMoveTo(path);
  }

  async function commitRename(oldPath: string, newName: string) {
    renamingPath = null;
    await doRename(oldPath, newName);
  }

  // ===== 最近列表的键盘操作 =====

  function recentItemKeydown(e: KeyboardEvent, path: string) {
    const cmd = e.metaKey || e.ctrlKey;
    if (e.key === "Enter" && !cmd) {
      e.preventDefault();
      renamingPath = path;
    } else if (e.key === "Backspace" && cmd && e.shiftKey) {
      e.preventDefault();
      void doDeletePermanently(path);
    } else if (e.key === "Backspace" && cmd) {
      e.preventDefault();
      void doTrash(path);
    } else if (e.key === "Backspace" && !cmd) {
      e.preventDefault();
      removeFromRecent(path);
    }
  }

  // ===== 选中态：⌘A 全选 / Esc 清空 =====
  //
  // 挂在 window 上，但只在焦点位于侧边栏内时生效，
  // 否则 ⌘A 应该全选编辑器内容（由 App.svelte 处理）。
  function onSidebarKeydown(e: KeyboardEvent) {
    if (!selection.sidebarFocused) return;

    const cmd = e.metaKey || e.ctrlKey;

    if (cmd && e.key.toLowerCase() === "a") {
      e.preventDefault();
      if (selection.lastActiveRegion === "recent") {
        selectAll("recent", sidebar.recent.map((r) => r.path));
      } else {
        selectAll("folders", sidebar.folderFlatPaths);
      }
      return;
    }

    if (e.key === "Escape") {
      e.preventDefault();
      clearSelection("recent");
      clearSelection("folders");
    }
  }

  // 最近列表的点击（带选中态）
  // 批量管理模式下：点击行只切换选中，不打开文件
  function onRecentClick(e: MouseEvent, path: string) {
    setActiveRegion("recent");
    if (selection.recent.mode) {
      checkboxToggle("recent", path);
      return;
    }
    const cmd = e.metaKey || e.ctrlKey;
    if (e.shiftKey) {
      rangeSelect("recent", path, sidebar.recent.map((r) => r.path));
    } else {
      toggleSelect("recent", path, cmd);
    }
    // ⌘/⇧ 点击是"多选"，别把文件也开了——选中态和打开是两回事
    if (!cmd && !e.shiftKey) {
      void openFileInTab(path);
    }
  }

  let unpinnedCount = $derived(sidebar.recent.filter((r) => !r.pinned).length);
</script>

<aside
  class="sidebar"
  class:collapsed={sidebar.collapsed}
  style={sidebar.collapsed ? undefined : `width: ${sidebar.width}px`}
  onfocusin={onSidebarFocusIn}
  onfocusout={onSidebarFocusOut}
>
  {#if !sidebar.collapsed}
    <!--
      顶部留白：卡片现在顶到窗口最上面，这一条给 macOS 红绿灯和它右边的
      三个图标（折叠/搜索/新建）腾地方——那些东西画在卡片上面，
      但 DOM 上都不在这里（红绿灯是系统画的，三个图标挂在 App.svelte 的 shell 上）。
      所以这里只是一块空白 + 窗口拖拽区，高度必须和 --cathaya-titlebar-h 一致。
    -->
    <div class="sidebar-topspace" data-tauri-drag-region></div>
    <div
      class="sidebar-resizer"
      class:dragging={widthDragging}
      onpointerdown={startWidthDrag}
      onpointermove={onWidthDrag}
      onpointerup={endWidthDrag}
      onpointercancel={endWidthDrag}
      role="separator"
      aria-orientation="vertical"
      aria-label="拖动调整侧边栏宽度"
      title="拖动调整宽度"
    ></div>
    <div class="sidebar-body" bind:this={bodyEl} class:dragging>
      <!-- ===== 区域 1：最近 ===== -->
      <section
        class="pane"
        class:pane-collapsed={sidebar.recentCollapsed}
        style={bothExpanded ? `flex-grow: ${sidebar.splitRatio}` : undefined}
      >
        <header class="pane-header">
          <button
            class="twist"
            onclick={toggleRecentSection}
            title={sidebar.recentCollapsed ? "展开最近" : "折叠最近"}
            aria-expanded={!sidebar.recentCollapsed}
          >
            <span class="chev" class:closed={sidebar.recentCollapsed}>
              <Icon name="chevron-down" size={10} />
            </span>
            <span class="pane-title">最近</span>
            {#if sidebar.recentCollapsed && sidebar.recent.length > 0}
              <span class="count">{sidebar.recent.length}</span>
            {/if}
          </button>
          {#if selection.recent.mode}
            <button class="cancel-batch" onclick={() => setMode("recent", false)} title="取消多选">取消多选</button>
          {/if}
          <button class="dots" onclick={recentSectionMenu} title="更多操作">
            <Icon name="dots" size={14} />
          </button>
        </header>

        {#if !sidebar.recentCollapsed}
          <div class="pane-scroll pane-scroll-virtual">
            {#if sidebar.recent.length === 0}
              <div class="empty">暂无最近文件</div>
            {:else}
              <VirtualList
                items={sidebar.recent}
                rowHeight={RECENT_CARD_HEIGHT}
                getKey={(r) => r.path}
              >
                {#snippet children(r)}
                  {@const selected = isSelected("recent", r.path)}
                  {@const isCurrent = currentFile.path === r.path}
                  {@const preview = previewOrFetch(r.path)}
                  {#if renamingPath === r.path}
                    <div
                      class="row renaming"
                      class:selected
                      class:current-file={isCurrent}
                    >
                      {#if selection.recent.mode}
                        <input
                          type="checkbox"
                          class="checkbox"
                          checked={selected}
                          onclick={(e) => {
                            e.stopPropagation();
                            checkboxToggle("recent", r.path);
                          }}
                        />
                      {/if}
                      <InlineInput
                        initialValue={r.name}
                        onCommit={(v) => void commitRename(r.path, v)}
                        onCancel={() => (renamingPath = null)}
                      />
                    </div>
                  {:else}
                    <button
                      class="row recent-card"
                      class:selected
                      class:current-file={isCurrent}
                      onclick={(e) => onRecentClick(e, r.path)}
                      oncontextmenu={(e) => recentItemMenu(e, r.path)}
                      onkeydown={(e) => recentItemKeydown(e, r.path)}
                      title={r.path}
                    >
                      {#if selection.recent.mode}
                        <input
                          type="checkbox"
                          class="checkbox"
                          checked={selected}
                          onclick={(e) => {
                            e.stopPropagation();
                            checkboxToggle("recent", r.path);
                          }}
                        />
                      {/if}
                      <span class="card-inner">
                        <span class="card-title">{r.name}</span>
                        {#if preview?.snippet}
                          <span class="card-snippet">{preview.snippet}</span>
                        {/if}
                        <span class="card-time">
                          {preview?.mtime ? formatMtime(preview.mtime) : ""}
                        </span>
                      </span>
                    </button>
                  {/if}
                {/snippet}
              </VirtualList>
            {/if}
          </div>
        {/if}
      </section>

      <!-- ===== 分隔线 ===== -->
      {#if bothExpanded}
        <div
          class="splitter"
          class:active={dragging}
          onpointerdown={startDrag}
          onpointermove={onDrag}
          onpointerup={endDrag}
          onpointercancel={endDrag}
          ondblclick={resetSplit}
          role="separator"
          aria-orientation="horizontal"
          aria-label="拖动调整两区高度，双击复位"
          title="拖动调整高度 · 双击复位"
        ></div>
      {/if}

      <!-- ===== 区域 2：文件夹 ===== -->
      <section
        class="pane"
        class:pane-collapsed={sidebar.foldersCollapsed}
        style={bothExpanded ? `flex-grow: ${1 - sidebar.splitRatio}` : undefined}
      >
        <header class="pane-header">
          <button
            class="twist"
            onclick={toggleFoldersSection}
            title={sidebar.foldersCollapsed ? "展开文件夹" : "折叠文件夹"}
            aria-expanded={!sidebar.foldersCollapsed}
          >
            <span class="chev" class:closed={sidebar.foldersCollapsed}>
              <Icon name="chevron-down" size={10} />
            </span>
            <span class="pane-title">文件夹</span>
            {#if sidebar.foldersCollapsed && sidebar.folders.length > 0}
              <span class="count">{sidebar.folders.length}</span>
            {/if}
          </button>
          {#if selection.folders.mode}
            <button class="cancel-batch" onclick={() => setMode("folders", false)} title="取消多选">取消多选</button>
          {/if}
          <button class="dots" onclick={foldersSectionMenu} title="更多操作">
            <Icon name="dots" size={14} />
          </button>
        </header>

        {#if !sidebar.foldersCollapsed}
          <div class="pane-scroll pane-scroll-virtual">
            {#if sidebar.folders.length === 0}
              <div class="empty">
                点 <span class="hint-btn">⋯</span> 导入文件夹
              </div>
            {:else}
              <FolderTree />
            {/if}
          </div>
        {/if}
      </section>

      <!-- 两个都折叠是合法状态，这里给个能点回来的提示，免得看起来像坏了 -->
      {#if sidebar.recentCollapsed && sidebar.foldersCollapsed}
        <div class="all-collapsed">
          <p>两个区都折叠了</p>
          <div class="all-collapsed-actions">
            <button onclick={toggleRecentSection}>
              展开最近{unpinnedCount + (sidebar.recent.length - unpinnedCount) > 0
                ? ` (${sidebar.recent.length})`
                : ""}
            </button>
            <button onclick={toggleFoldersSection}>
              展开文件夹{sidebar.folders.length > 0 ? ` (${sidebar.folders.length})` : ""}
            </button>
          </div>
        </div>
      {/if}
    </div>

    <!-- ===== 底栏：左设置，右外观三格 ===== -->
    <footer class="sidebar-foot">
      <div class="foot-left">
        <button
          class="foot-btn"
          onclick={onOpenSettings}
          title="⌘, 设置"
          aria-label="设置"
        >
          <Icon name="gear" size={15} />
        </button>
        {#if appVersion}
          <span class="foot-version" title="当前版本 v{appVersion}">v{appVersion}</span>
        {/if}
      </div>

      <!-- 三格连体开关：太阳 / 月亮 / 显示器（跟随系统），当前项高亮 -->
      <div class="theme-seg" role="group" aria-label="外观">
        {#each themeOptions as opt (opt.mode)}
          <button
            class="seg-cell"
            class:active={settings.themeMode === opt.mode}
            onclick={() => setSetting("themeMode", opt.mode)}
            title={opt.title}
            aria-label={opt.title}
            aria-pressed={settings.themeMode === opt.mode}
          >
            <Icon name={opt.icon} size={14} />
          </button>
        {/each}
      </div>
    </footer>
  {/if}
</aside>

{#if menu.visible}
  <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={closeMenu} />
{/if}

<style>
  /* 悬浮卡片：不贴边、不用分割线，靠圆角 + 阴影和背景区分层次。
     （作者明确要求「整体是一整块一致的东西，尽量不要线条分割」，
       所以这里没有 border，只有极轻的 surface 色差和阴影。） */
  .sidebar {
    width: 280px;
    flex-shrink: 0;
    background: var(--cathaya-surface);
    border-radius: var(--cathaya-card-radius);
    box-shadow: var(--cathaya-shadow-1);
    /* 上下缝隙一致（作者的要求），卡片看起来是"居中悬浮"的一张。
       红绿灯不会压在上边缘上——它被 Rust 侧挪到了这条缝隙下面，
       见 src-tauri/src/traffic_lights.rs。 */
    margin: var(--cathaya-card-gap) 0 var(--cathaya-card-gap) var(--cathaya-card-gap);
    display: flex;
    flex-direction: column;
    overflow: hidden;
    transition: width 0.15s ease, margin 0.15s ease;
    position: relative;
  }

  /* 给红绿灯 + 三个图标腾出的顶部留白，见 markup 里的注释 */
  .sidebar-topspace {
    flex-shrink: 0;
    height: var(--cathaya-titlebar-h);
    -webkit-app-region: drag;
  }

  /* 折叠 = 整条收掉并消失（不是缩成图标栏）。
     margin 也要归零，否则内容区左边会留一条 0.7rem 的空白，
     看起来像"没收干净"。 */
  .sidebar.collapsed {
    width: 0;
    margin: 0;
    box-shadow: none;
  }

  /* 右侧宽度拖拽手柄：命中区 6px。
     贴 right:0 而不是 -2px —— 卡片有 overflow:hidden + 圆角，
     溢出到外面的部分会被裁掉，抓不到。 */
  .sidebar-resizer {
    position: absolute;
    right: 0;
    top: 0;
    bottom: 0;
    width: 6px;
    cursor: ew-resize;
    z-index: 5;
  }

  .sidebar-resizer:hover,
  .sidebar-resizer.dragging {
    background: var(--cathaya-accent);
    opacity: 0.4;
  }

  .sidebar-body {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    padding: 0.3rem 0;
  }

  /* 拖拽期间禁掉选中，否则鼠标划过会把文件名刷成蓝的 */
  .sidebar-body.dragging {
    user-select: none;
    cursor: row-resize;
  }

  /* ===== 底栏：左设置齿轮，右外观三格 =====
     没有 border-top —— 卡片内部同样不要分割线，靠 padding 拉开距离。 */
  /* 左下角：设置按钮 + 旁边的版本号纯文字 */
  .foot-left {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    min-width: 0;
  }

  /* 版本号就是一行灰字：不加边框、不做成按钮，只是让人一眼看到当前版本。
     用 tabular-nums 让 0.5.0 → 0.5.1 这种变化不抖动。 */
  .foot-version {
    font-size: var(--cathaya-fs-12, 12px);
    color: var(--cathaya-faint);
    font-variant-numeric: tabular-nums;
    letter-spacing: 0.01em;
    user-select: none;
    white-space: nowrap;
  }

  .sidebar-foot {
    flex-shrink: 0;
    display: flex;
    align-items: center;
    justify-content: space-between;
    /* 左右 0.5rem：与卡片 18px 圆角构成同心关系（内圆角 = 18 − 8 = 10） */
    padding: 0.35rem 0.5rem 0.5rem;
  }

  /* 设置按钮：圆形外框。裸图标在卡片角上显得"飘"，给一圈描边把它钉住，
     形状与侧栏的圆角语言呼应（2026-12-08 作者要求）。 */
  .foot-btn {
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
  .foot-btn:hover {
    background: var(--cathaya-hover);
    color: var(--cathaya-fg);
    border-color: var(--cathaya-muted);
  }
  /* 按压靠底色加深一档，不用 scale——缩放会让 30px 的圆抖一下 */
  .foot-btn:active {
    background: var(--cathaya-selection);
  }

  /* 连体三格：外层给底色和圆角，里面三个 cell 无边框紧挨着，
     选中的那个用 surface 色 + 阴影"浮起来"（macOS 分段控件的做法）。 */
  .theme-seg {
    display: flex;
    background: var(--cathaya-hover);
    /* 同心圆角：18（卡片）− 8（foot 内距）= 10 */
    border-radius: var(--cathaya-radius-inset);
    padding: 2px;
    gap: 2px;
  }

  .seg-cell {
    width: 28px;
    height: 20px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: none;
    border: none;
    /* 10（外层）− 2（外层 padding）= 8 */
    border-radius: var(--cathaya-radius-tight);
    color: var(--cathaya-muted);
    cursor: pointer;
    transition:
      background-color var(--cathaya-motion-fast) ease,
      color var(--cathaya-motion-fast) ease;
  }

  .seg-cell:hover {
    color: var(--cathaya-fg);
  }

  .seg-cell:active {
    background: var(--cathaya-border);
  }

  .seg-cell.active {
    background: var(--cathaya-surface);
    color: var(--cathaya-accent);
    box-shadow: 0 1px 2px rgba(0, 0, 0, 0.12);
  }

  .pane {
    display: flex;
    flex-direction: column;
    min-height: 0;
    flex-basis: 0;
    /* flex-grow 由内联 style 给（都展开时按 splitRatio 分） */
    flex-grow: 1;
  }

  /* 折叠的区只占标题那一行的高度，不参与空间分配 */
  .pane.pane-collapsed {
    flex-grow: 0;
    flex-basis: auto;
  }

  .pane-header {
    flex-shrink: 0;
    display: flex;
    align-items: center;
    justify-content: space-between;
    /* 左内边距 = 0.5rem，和 FolderTree 的 .root-header / .entry 同一个基准，
       这样「文件夹」这个分组标题的箭头能和下面第一层文件夹的图标对齐 */
    padding: 0.25rem 0.5rem 0.25rem 0.5rem;
  }

  .twist {
    display: flex;
    align-items: center;
    gap: 0.35rem;
    flex: 1;
    min-width: 0;
    background: none;
    border: none;
    padding: 0.15rem 0.25rem;
    cursor: pointer;
    border-radius: 4px;
    font: inherit;
    color: var(--cathaya-muted);
    text-align: left;
  }

  .twist:hover {
    background: var(--cathaya-hover);
    color: var(--cathaya-fg);
  }

  /* 与 FolderTree 的 .icon 同宽同右距，分组标题的箭头才能和树里的文件夹图标对齐 */
  .chev {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 1rem;
    flex-shrink: 0;
    color: var(--cathaya-muted);
    transition: transform var(--cathaya-motion-fast) ease;
  }

  .chev.closed {
    transform: rotate(-90deg);
  }

  .pane-title {
    font-size: var(--cathaya-fs-11);
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.08em;
  }

  .count {
    font-size: var(--cathaya-fs-11);
    padding: 0 0.3rem;
    border-radius: 8px;
    background: var(--cathaya-border);
    color: var(--cathaya-muted);
  }

  .cancel-batch {
    flex-shrink: 0;
    background: none;
    border: 1px solid var(--cathaya-border);
    border-radius: 4px;
    padding: 0.1rem 0.4rem;
    font-size: var(--cathaya-fs-11);
    color: var(--cathaya-muted);
    cursor: pointer;
    font-family: inherit;
  }

  .cancel-batch:hover {
    background: var(--cathaya-hover);
    color: var(--cathaya-fg);
  }

  .dots {
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: none;
    border: none;
    cursor: pointer;
    color: var(--cathaya-muted);
    padding: 0.2rem 0.35rem;
    border-radius: 4px;
    transition:
      background-color var(--cathaya-motion-fast) ease,
      color var(--cathaya-motion-fast) ease;
  }

  .dots:hover {
    color: var(--cathaya-fg);
    background: var(--cathaya-hover);
  }

  .dots:active {
    transform: scale(0.92);
  }

  .pane-scroll {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    overflow-x: hidden;
  }

  .pane-scroll-virtual {
    /* 虚拟滚动组件自己管理滚动条 */
    overflow: hidden;
    display: flex;
    flex-direction: column;
  }

  /* 分隔线：视觉上 1px，命中区 7px（1px 的线鼠标根本抓不住） */
  .splitter {
    flex-shrink: 0;
    height: 7px;
    margin: 0.15rem 0;
    cursor: row-resize;
    position: relative;
  }

  .splitter::after {
    content: "";
    position: absolute;
    left: 0.5rem;
    right: 0.5rem;
    top: 3px;
    height: 1px;
    background: var(--cathaya-border);
  }

  .splitter:hover::after,
  .splitter.active::after {
    background: var(--cathaya-accent);
    top: 2px;
    height: 3px;
    border-radius: 2px;
  }

  .empty {
    padding: 0.4rem 1rem;
    font-size: var(--cathaya-fs-13);
    color: var(--cathaya-muted);
    font-style: italic;
  }

  .hint-btn {
    display: inline-block;
    padding: 0 0.3rem;
    background: var(--cathaya-border);
    border-radius: 3px;
    font-style: normal;
  }

  .all-collapsed {
    margin-top: auto;
    padding: 1rem 0.8rem;
    text-align: center;
    font-size: var(--cathaya-fs-13);
    color: var(--cathaya-muted);
  }

  .all-collapsed-actions {
    margin-top: 0.5rem;
    display: flex;
    flex-direction: column;
    gap: 0.3rem;
  }

  .all-collapsed-actions button {
    background: none;
    border: 1px solid var(--cathaya-border);
    border-radius: 4px;
    padding: 0.25rem 0.5rem;
    font: inherit;
    font-size: var(--cathaya-fs-13);
    color: var(--cathaya-fg);
    cursor: pointer;
  }

  .all-collapsed-actions button:hover {
    background: var(--cathaya-hover);
  }

  .row {
    display: flex;
    align-items: center;
    width: 100%;
    background: none;
    border: none;
    padding: 0.3rem 0.8rem;
    color: var(--cathaya-fg);
    cursor: pointer;
    text-align: left;
    font: inherit;
    gap: 0.45rem;
  }

  .row.renaming {
    cursor: default;
    /* 重命名行和卡片同一套几何（整行命中区），切进/切出时位置不跳 */
    height: 100%;
    /* 左右 8px：和 pane-header、sidebar-foot 落在同一条竖线上。
       纵向 3px 是卡片之间的呼吸，不是对齐基准。 */
    padding: 3px 0.5rem;
  }

  /* ===== 最近卡片：标题 1 行 + 摘要 2 行 + 修改时间 1 行 =====
     命中区必须铺满整行（高 86px）：之前卡片视觉和命中区一样大、卡片间
     留了 3px 死区，快节奏点击时经常点进死区没反应，像「要点两遍」。
     现在按钮铺满整行，卡片的视觉背景画在内层的 .card-inner 上。 */
  .recent-card {
    display: flex;
    align-items: stretch;
    width: 100%;
    height: 100%;
    padding: 3px 0.35rem;
    background: none;
  }

  .card-inner {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    gap: 1px;
    padding: 0.45rem 0.6rem;
    /* 卡片内一层控件：18 − 8 = 10 */
    border-radius: var(--cathaya-radius-inset);
    transition: background-color var(--cathaya-motion-fast) ease;
  }

  .recent-card:hover .card-inner {
    background: var(--cathaya-hover);
  }

  /* 选中只有一档：浅强调底，文字颜色不变。
     「当前打开的文件」不再单独画竖线——那是第二套语义，用户得学两次。 */
  .recent-card.selected .card-inner,
  .recent-card.current-file .card-inner {
    background: var(--cathaya-selection);
  }

  .recent-card.selected:hover .card-inner,
  .recent-card.current-file:hover .card-inner {
    background: var(--cathaya-selection-strong);
  }

  .recent-card .checkbox {
    align-self: center;
  }

  .card-title {
    font-size: var(--cathaya-fs-13);
    font-weight: 600;
    line-height: 1.35;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .card-snippet {
    font-size: var(--cathaya-fs-12);
    line-height: 1.45;
    color: var(--cathaya-muted);
    overflow-wrap: break-word;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }

  .card-time {
    font-size: var(--cathaya-fs-11);
    line-height: 1.3;
    color: var(--cathaya-muted);
    font-variant-numeric: tabular-nums;
  }

  /* 选中态改成浅强调底之后，这两行白字就看不清了（背景不是深色）。
     它们本来是给旧的「实心绿底 + 白字」配色准备的残留。 */

  .checkbox {
    flex-shrink: 0;
    cursor: pointer;
    accent-color: var(--cathaya-accent);
  }
</style>
