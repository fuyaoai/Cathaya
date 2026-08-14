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
  import { onMount, onDestroy } from "svelte";
  import { open } from "@tauri-apps/plugin-dialog";
  import { writeText } from "@tauri-apps/plugin-clipboard-manager";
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
  import { settings } from "../stores/settings.svelte";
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

  onMount(() => {
    initSidebar();
    window.addEventListener("keydown", onSidebarKeydown);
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

  const RECENT_ROW_HEIGHT = 44;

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

  async function pickFolder() {
    const selected = await open({
      directory: true,
      multiple: false,
      title: "选择文件夹",
    });
    if (typeof selected === "string") await addFolder(selected);
  }

  function foldersSectionMenu(e: MouseEvent) {
    openMenuUnderButton(e, [
      { label: "导入文件夹…", shortcut: "⌘⇧O", onClick: () => void pickFolder() },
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

  function formatTime(ts: number): string {
    const diff = Date.now() - ts;
    const m = Math.floor(diff / 60000);
    if (m < 1) return "刚刚";
    if (m < 60) return `${m} 分钟前`;
    const h = Math.floor(m / 60);
    if (h < 24) return `${h} 小时前`;
    const d = Math.floor(h / 24);
    if (d < 7) return `${d} 天前`;
    return new Date(ts).toLocaleDateString("zh-CN");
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
          <button class="dots" onclick={recentSectionMenu} title="更多操作">⋯</button>
        </header>

        {#if !sidebar.recentCollapsed}
          <div class="pane-scroll pane-scroll-virtual">
            {#if sidebar.recent.length === 0}
              <div class="empty">暂无最近文件</div>
            {:else}
              <VirtualList items={sidebar.recent} rowHeight={RECENT_ROW_HEIGHT}>
                {#snippet children(r)}
                  {@const selected = isSelected("recent", r.path)}
                  {@const isCurrent = currentFile.path === r.path}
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
                      class="row recent-item"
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
                      <span class="info">
                        <span class="name">{r.name}</span>
                        <span class="meta">{formatTime(r.openedAt)}</span>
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
          <button class="dots" onclick={foldersSectionMenu} title="更多操作">⋯</button>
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
  {/if}
</aside>

{#if menu.visible}
  <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={closeMenu} />
{/if}

<style>
  .sidebar {
    width: 280px;
    flex-shrink: 0;
    border-right: 1px solid var(--cathaya-border);
    background: var(--cathaya-surface);
    display: flex;
    flex-direction: column;
    overflow: hidden;
    transition: width 0.15s ease;
    position: relative;
  }

  .sidebar.collapsed {
    width: 0;
    border-right: none;
  }

  /* 右侧宽度拖拽手柄：视觉上 1px 高亮，命中区 5px */
  .sidebar-resizer {
    position: absolute;
    right: -2px;
    top: 0;
    bottom: 0;
    width: 5px;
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
    padding: 0.25rem 0.5rem 0.25rem 0.35rem;
  }

  .twist {
    display: flex;
    align-items: center;
    gap: 0.25rem;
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
    background: var(--cathaya-border);
    color: var(--cathaya-fg);
  }

  .chev {
    display: inline-block;
    font-size: 0.6rem;
    transition: transform 0.12s ease;
    width: 0.8em;
  }

  .chev.closed {
    transform: rotate(-90deg);
  }

  .pane-title {
    font-size: 0.7rem;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.08em;
  }

  .count {
    font-size: 0.65rem;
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
    font-size: 0.7rem;
    color: var(--cathaya-muted);
    cursor: pointer;
    font-family: inherit;
  }

  .cancel-batch:hover {
    background: var(--cathaya-border);
    color: var(--cathaya-fg);
  }

  .dots {
    flex-shrink: 0;
    background: none;
    border: none;
    cursor: pointer;
    color: var(--cathaya-muted);
    font-size: 1.1rem;
    font-weight: 600;
    line-height: 1;
    padding: 0.1rem 0.35rem;
    border-radius: 3px;
    font-family: inherit;
  }

  .dots:hover {
    color: var(--cathaya-fg);
    background: var(--cathaya-border);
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
    font-size: 0.8rem;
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
    font-size: 0.78rem;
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
    font-size: 0.78rem;
    color: var(--cathaya-fg);
    cursor: pointer;
  }

  .all-collapsed-actions button:hover {
    background: var(--cathaya-border);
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
  }

  .recent-item:hover {
    background: var(--cathaya-border);
  }

  .recent-item.selected,
  .recent-item.selected:hover {
    background: var(--cathaya-accent);
    color: white;
  }

  .recent-item.current-file {
    border-left: 3px solid var(--cathaya-accent);
    padding-left: calc(0.8rem - 3px);
  }

  .recent-item.selected.current-file {
    border-left: 3px solid rgba(255, 255, 255, 0.6);
  }

  .info {
    flex: 1;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }

  .name {
    font-size: 0.85rem;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .meta {
    font-size: 0.7rem;
    color: var(--cathaya-muted);
  }

  .recent-item.selected .meta {
    color: rgba(255, 255, 255, 0.7);
  }

  .checkbox {
    flex-shrink: 0;
    cursor: pointer;
    accent-color: var(--cathaya-accent);
  }
</style>
