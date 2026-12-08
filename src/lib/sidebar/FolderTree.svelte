<!--
  FolderTree.svelte
  文件夹区的主渲染组件。

  以前是递归渲染：每个 FolderTree 实例渲染一层，展开目录就再嵌套一个 FolderTree。
  现在要支持 §8.1 的虚拟滚动，所以改成"先拉平、再虚拟渲染"：
  - 用 flattenTree.svelte.ts 的 useFlatFolders() 产出按 DOM 顺序的 FlatRow[]
  - 用 VirtualList.svelte 只渲染可视区
  - 缩进用 padding-left / margin-left 按 depth 算，不再靠递归嵌套

  顶层导入文件夹 vs 树内子文件夹的菜单区分、D1 删除语义、内联命名等规则保持不变。
-->
<script lang="ts">
  import { writeText } from "@tauri-apps/plugin-clipboard-manager";

  import {
    sidebar,
    ensureDirLoaded,
    toggleExpanded,
    collapseSubtree,
    revealInFinder,
    removeFolder,
    fsVersion,
    baseName,
    setFolderFlatPaths,
  } from "../stores/sidebar.svelte";
  import { currentFile } from "../stores/cathaya.svelte";
  import { openFileInTab, newTab } from "../stores/tabs.svelte";
  import { settings } from "../stores/settings.svelte";
  import { showToast } from "../stores/toast.svelte";
  import {
    selection,
    toggleSelect,
    rangeSelect,
    selectAll,
    clearSelection,
    isSelected,
    setActiveRegion,
    checkboxToggle,
  } from "../stores/selection.svelte";

  import ContextMenu from "./ContextMenu.svelte";
  import InlineInput from "./InlineInput.svelte";
  import VirtualList from "./VirtualList.svelte";
  import Icon from "../ui/Icon.svelte";
  import { SEP, type MenuItem } from "./menu";
  import { useFlatFolders, insertCreatingRow, SHOWN_EXT, type FlatRow } from "./flattenTree.svelte";
  import { foldersBulkMenu } from "./BulkMenu";
  import {
    doCopy,
    doCreateDir,
    doCreateFile,
    doDeletePermanently,
    doMoveTo,
    doRename,
    doTrash,
  } from "./fileops";

  const ROW_HEIGHT = 28;

  const getFlatRows = useFlatFolders();
  let flatRows = $derived(getFlatRows());

  // 任何展开的目录都需要确保已加载。
  // ensureDirLoaded 内部有 TTL 和 loadingDirs 去重，所以这里可以放心遍历。
  $effect(() => {
    void fsVersion.n;
    for (const row of flatRows) {
      if (row.isDir && sidebar.expanded.has(row.path)) {
        void ensureDirLoaded(row.path);
      }
    }
  });

  // ===== 右键菜单 =====

  let menu = $state<{ visible: boolean; x: number; y: number; items: MenuItem[] }>({
    visible: false,
    x: 0,
    y: 0,
    items: [],
  });

  function openMenu(e: MouseEvent, items: MenuItem[]) {
    e.preventDefault();
    e.stopPropagation();
    menu = { visible: true, x: e.clientX, y: e.clientY, items };
  }

  function closeMenu() {
    menu.visible = false;
  }

  // ===== 内联编辑状态 =====

  let renaming = $state<string | null>(null);
  let creating = $state<{ parent: string; type: "file" | "dir" } | null>(null);

  async function startCreate(parent: string, type: "file" | "dir") {
    if (!sidebar.expanded.has(parent)) await toggleExpanded(parent);
    creating = { parent, type };
  }

  async function commitCreate(name: string) {
    const c = creating;
    creating = null;
    if (!c) return;
    if (c.type === "dir") {
      await doCreateDir(c.parent, name);
    } else {
      const p = await doCreateFile(c.parent, name);
      if (p) await openFileInTab(p);
    }
  }

  async function commitRename(oldPath: string, newName: string) {
    renaming = null;
    await doRename(oldPath, newName);
  }

  const soon = (what: string) => () => showToast(`${what}：即将支持`);

  // ===== 菜单内容 =====

  function topFolderMenu(e: MouseEvent, path: string) {
    openMenu(e, [
      { label: "新建文件", onClick: () => startCreate(path, "file") },
      { label: "新建文件夹", onClick: () => startCreate(path, "dir") },
      SEP,
      { label: "在访达中显示", onClick: () => void revealInFinder(path) },
      { label: "复制路径", onClick: () => void writeText(path) },
      { label: "折叠全部子项", onClick: () => collapseSubtree(path) },
      SEP,
      {
        label: "移出侧边栏",
        onClick: () => {
          removeFolder(path);
          showToast(`已移出侧边栏：${baseName(path)}（文件夹本身没动）`);
        },
      },
    ]);
  }

  function subFolderMenu(e: MouseEvent, path: string) {
    if (selection.folders.selected.size > 0 && selection.folders.selected.has(path)) {
      openMenu(e, foldersBulkMenu());
      return;
    }
    clearSelection("folders");
    openMenu(e, [
      { label: "新建文件", onClick: () => startCreate(path, "file") },
      { label: "新建文件夹", onClick: () => startCreate(path, "dir") },
      SEP,
      { label: "移动到…", onClick: () => void doMoveTo(path) },
      { label: "重命名", shortcut: "↩", onClick: () => (renaming = path) },
      SEP,
      { label: "在访达中显示", onClick: () => void revealInFinder(path) },
      { label: "复制路径", onClick: () => void writeText(path) },
      { label: "折叠全部子项", onClick: () => collapseSubtree(path) },
      SEP,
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

  function fileMenu(e: MouseEvent, path: string) {
    if (selection.folders.selected.size > 0 && selection.folders.selected.has(path)) {
      openMenu(e, foldersBulkMenu());
      return;
    }
    clearSelection("folders");
    openMenu(e, [
      { label: "打开", onClick: () => void openFileInTab(path) },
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
      { label: "在新窗口打开", shortcut: "⌘⇧N", onClick: soon("多窗口") },
      SEP,
      { label: "移动到…", onClick: () => void doMoveTo(path) },
      { label: "创建副本", onClick: () => void doCopy(path) },
      { label: "重命名", shortcut: "↩", onClick: () => (renaming = path) },
      SEP,
      { label: "在访达中显示", onClick: () => void revealInFinder(path) },
      { label: "复制路径", onClick: () => void writeText(path) },
      SEP,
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

  // ===== 键盘 =====

  function entryKeydown(e: KeyboardEvent, path: string, canDelete: boolean) {
    const cmd = e.metaKey || e.ctrlKey;
    if (e.key === "Enter" && !cmd) {
      e.preventDefault();
      renaming = path;
    } else if (e.key === "Backspace" && cmd && canDelete) {
      e.preventDefault();
      if (e.shiftKey) void doDeletePermanently(path);
      else void doTrash(path);
    }
  }

  function onDirClick(e: MouseEvent, path: string) {
    setActiveRegion("folders");
    const cmd = e.metaKey || e.ctrlKey;
    if (e.shiftKey) {
      rangeSelect("folders", path, flatRows.map((r) => r.path));
    } else {
      toggleSelect("folders", path, cmd);
    }
    // ⌘/⇧ 点击是"多选"，别顺手把目录也展开了（Finder 里 ⌘ 点文件夹只选中）
    if (!cmd && !e.shiftKey) {
      void toggleExpanded(path);
    }
  }

  function onFileClick(e: MouseEvent, path: string) {
    setActiveRegion("folders");
    const cmd = e.metaKey || e.ctrlKey;
    if (e.shiftKey) {
      rangeSelect("folders", path, flatRows.map((r) => r.path));
    } else {
      toggleSelect("folders", path, cmd);
    }
    // ⌘/⇧ 点击是"多选"，别把文件也开了——选中态和打开是两回事
    if (!cmd && !e.shiftKey) {
      void openFileInTab(path);
    }
  }

  // ⌘A 全选由 Sidebar 统一处理（避免两处监听器冲突）
  // 这里只需把 flatPaths 同步给 store
  $effect(() => {
    setFolderFlatPaths(flatRows.map((r) => r.path));
  });

  let displayRows = $derived(insertCreatingRow(flatRows, creating));
</script>

{#snippet linkMark(item: FlatRow)}
  <!-- 符号链接状态标记（PRD §3.1.3-A ⑤）：🔗 链接 / 🔁 循环 / ⛓️ 断链 / 替身 -->
  {#if item.linkLoop}
    <span class="link-mark loop" title="循环链接：目标指向它的某个祖先目录">
      🔁
    </span>
  {:else if item.isSymlink && item.linkBroken}
    <span class="link-mark broken" title="链接已断：目标不存在">
      ⛓️
    </span>
  {:else if item.isSymlink}
    <span
      class="link-mark"
      title={item.linkTarget ? `链接到 ${item.linkTarget}` : "符号链接"}
    >
      <Icon name="link" size={10} />
    </span>
  {:else if item.isAlias}
    <span class="link-mark alias" title="Finder 替身：Cathaya 暂不支持解析，无法打开">
      替身
    </span>
  {/if}
{/snippet}

<div class="folder-tree">
  <VirtualList items={displayRows} rowHeight={ROW_HEIGHT}>
    {#snippet children(item, index)}
      {@const isExpanded = item.isDir && sidebar.expanded.has(item.path)}
      {@const isCurrentFile = currentFile.path === item.path}
      {@const isOnPath = currentFile.path?.startsWith(item.path + "/")}
      {@const selected = isSelected("folders", item.path)}
      {@const indent = item.depth * 0.9}

      {#if item.path.startsWith("__creating__@")}
        <div class="entry creating" style="padding-left: calc(0.4rem + {indent}rem);">
          {#if selection.folders.mode}
            <input
              type="checkbox"
              class="checkbox"
              checked={false}
              disabled
            />
          {/if}
          <span class="chevron placeholder">·</span>
          <span class="icon"><Icon name={creating?.type === "dir" ? "folder" : "document"} size={13} /></span>
          <InlineInput
            placeholder={creating?.type === "dir" ? "文件夹名" : "文件名（默认 .md）"}
            selectStem={false}
            onCommit={(v) => void commitCreate(v)}
            onCancel={() => (creating = null)}
          />
        </div>
      {:else if item.path.startsWith("__error__@")}
        <div
          class="entry error-row"
          style="padding-left: calc(0.4rem + {indent}rem);"
          title={item.error}
        >
          <span class="chevron placeholder">·</span>
          <Icon name="warning" size={12} />
          <span class="name">{item.name}</span>
        </div>
      {:else if item.isTopLevel}
        {#if renaming === item.path}
          <div class="root-header renaming" style="padding-left: {indent}rem;">
            {#if selection.folders.mode}
              <input
                type="checkbox"
                class="checkbox"
                checked={selected}
                onclick={(e) => {
                  e.stopPropagation();
                  checkboxToggle("folders", item.path);
                }}
              />
            {/if}
            <span class="icon"><Icon name="folder" size={13} /></span>
            <InlineInput
              initialValue={baseName(item.path)}
              selectStem={false}
              onCommit={(v) => void commitRename(item.path, v)}
              onCancel={() => (renaming = null)}
            />
          </div>
        {:else}
          <button
            class="root-header"
            class:selected
            class:current-file={isCurrentFile}
            style="padding-left: {indent}rem;"
            onclick={(e) => {
              if (selection.folders.mode) {
                e.preventDefault();
                checkboxToggle("folders", item.path);
                return;
              }
              setActiveRegion("folders");
              void toggleExpanded(item.path);
            }}
            oncontextmenu={(e) => topFolderMenu(e, item.path)}
            onkeydown={(e) => entryKeydown(e, item.path, false)}
            title={item.path}
          >
            {#if selection.folders.mode}
              <input
                type="checkbox"
                class="checkbox"
                checked={selected}
                onclick={(e) => {
                  e.stopPropagation();
                  checkboxToggle("folders", item.path);
                }}
              />
            {/if}
            <span class="icon"><Icon name="folder" size={13} /></span>
            <span class="root-name">{baseName(item.path)}</span>
          </button>
        {/if}
      {:else if item.isDir}
        {#if renaming === item.path}
          <div class="entry renaming" style="padding-left: calc(0.4rem + {indent}rem);">
            {#if selection.folders.mode}
              <input
                type="checkbox"
                class="checkbox"
                checked={selected}
                onclick={(e) => {
                  e.stopPropagation();
                  checkboxToggle("folders", item.path);
                }}
              />
            {/if}
            <span class="chevron placeholder">·</span>
            <span class="icon"><Icon name="folder" size={13} /></span>
            <InlineInput
              initialValue={item.name}
              selectStem={false}
              onCommit={(v) => void commitRename(item.path, v)}
              onCancel={() => (renaming = null)}
            />
          </div>
        {:else}
          <button
            class="entry dir"
            class:selected
            class:current-file={isCurrentFile}
            class:on-path={isOnPath}
            class:loop={item.linkLoop}
            style="padding-left: calc(0.4rem + {indent}rem);"
            onclick={(e) => {
              if (selection.folders.mode) {
                e.preventDefault();
                checkboxToggle("folders", item.path);
                return;
              }
              onDirClick(e, item.path);
            }}
            oncontextmenu={(e) => subFolderMenu(e, item.path)}
            onkeydown={(e) => entryKeydown(e, item.path, true)}
            title={item.path}
          >
            {#if selection.folders.mode}
              <input
                type="checkbox"
                class="checkbox"
                checked={selected}
                onclick={(e) => {
                  e.stopPropagation();
                  checkboxToggle("folders", item.path);
                }}
              />
            {/if}
            <span class="chevron">
              <Icon name={isExpanded ? "chevron-down" : "chevron-right"} size={11} />
            </span>
            <span class="icon"><Icon name="folder" size={13} /></span>
            <span class="name">{item.name}</span>
            {@render linkMark(item)}
          </button>
        {/if}
      {:else}
        {#if renaming === item.path}
          <div class="entry renaming" style="padding-left: calc(0.4rem + {indent}rem);">
            {#if selection.folders.mode}
              <input
                type="checkbox"
                class="checkbox"
                checked={selected}
                onclick={(e) => {
                  e.stopPropagation();
                  checkboxToggle("folders", item.path);
                }}
              />
            {/if}
            <span class="chevron placeholder">·</span>
            <InlineInput
              initialValue={item.name}
              selectStem={true}
              onCommit={(v) => void commitRename(item.path, v)}
              onCancel={() => (renaming = null)}
            />
          </div>
        {:else}
          <button
            class="entry file"
            class:selected
            class:current-file={isCurrentFile}
            class:broken={item.linkBroken}
            style="padding-left: calc(0.4rem + {indent}rem);"
            onclick={(e) => {
              if (selection.folders.mode) {
                e.preventDefault();
                checkboxToggle("folders", item.path);
                return;
              }
              if (item.isAlias) {
                // Finder 替身：只识别不解析，拦下来别当文本打开（会乱码）
                showToast("Finder 替身文件：暂不支持解析，无法打开");
                return;
              }
              onFileClick(e, item.path);
            }}
            oncontextmenu={(e) => fileMenu(e, item.path)}
            onkeydown={(e) => entryKeydown(e, item.path, true)}
            title={item.path}
          >
            {#if selection.folders.mode}
              <input
                type="checkbox"
                class="checkbox"
                checked={selected}
                onclick={(e) => {
                  e.stopPropagation();
                  checkboxToggle("folders", item.path);
                }}
              />
            {/if}
            <span class="chevron placeholder">·</span>
            <span class="name">{item.name}</span>
            {@render linkMark(item)}
          </button>
        {/if}
      {/if}
    {/snippet}
  </VirtualList>
</div>

{#if menu.visible}
  <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={closeMenu} />
{/if}

<style>
  .folder-tree {
    height: 100%;
    padding: 0 0.35rem;
  }

  .root-header {
    display: flex;
    align-items: center;
    gap: 0.3rem;
    width: 100%;
    height: 100%;
    background: none;
    border: none;
    font: inherit;
    font-size: 0.75rem;
    font-weight: 600;
    color: var(--cathaya-muted);
    text-transform: uppercase;
    letter-spacing: 0.04em;
    cursor: pointer;
    border-radius: 4px;
    text-align: left;
    box-sizing: border-box;
  }

  .root-header:hover {
    background: var(--cathaya-hover);
    color: var(--cathaya-fg);
  }

  .root-header.renaming {
    cursor: default;
    text-transform: none;
  }

  .root-header.current-file {
    border-left: 3px solid var(--cathaya-accent);
    padding-left: calc(0.4rem - 3px);
  }

  .root-name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .entry {
    display: flex;
    align-items: center;
    width: 100%;
    height: 100%;
    background: none;
    border: none;
    color: var(--cathaya-fg);
    cursor: pointer;
    text-align: left;
    font: inherit;
    border-radius: 4px;
    font-size: 0.85rem;
    line-height: 1.4;
    box-sizing: border-box;
    transition: background-color var(--cathaya-motion-fast) ease;
  }

  .entry.renaming,
  .entry.creating,
  .entry.error-row {
    cursor: default;
  }

  .entry.error-row {
    color: var(--cathaya-muted);
    font-style: italic;
    opacity: 0.85;
    gap: 0.3rem;
  }

  .entry.error-row:hover {
    background: none;
  }

  .entry:not(.renaming):not(.creating):hover {
    background: var(--cathaya-hover);
  }

  .entry.current-file,
  .entry.current-file:hover {
    border-left: 3px solid var(--cathaya-accent);
    padding-left: calc(0.4rem - 3px);
  }

  .entry.selected,
  .entry.selected:hover,
  .root-header.selected,
  .root-header.selected:hover {
    background: var(--cathaya-accent-fill);
    color: white;
  }

  .entry.selected.current-file,
  .entry.selected.current-file:hover {
    background: var(--cathaya-accent-fill);
    color: white;
    border-left: 3px solid rgba(255, 255, 255, 0.6);
  }

  .entry.on-path .name {
    font-weight: 600;
  }

  .chevron {
    display: inline-block;
    width: 0.9em;
    font-size: 0.95em;
    line-height: 1;
    text-align: center;
    color: var(--cathaya-fg);
    opacity: 0.75;
    flex-shrink: 0;
  }

  .chevron.placeholder {
    color: transparent;
  }

  .icon {
    margin-right: 0.3rem;
    font-size: 0.85em;
    flex-shrink: 0;
  }

  .name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  /* 符号链接状态标记（PRD §3.1.3-A ⑤） */
  .link-mark {
    margin-left: 0.25rem;
    font-size: 0.75em;
    opacity: 0.55;
    flex-shrink: 0;
    line-height: 1;
  }

  .link-mark.loop {
    color: var(--cathaya-warning);
    opacity: 0.95;
  }

  .link-mark.broken {
    color: var(--cathaya-muted);
    opacity: 0.7;
  }

  /* Finder 替身：徽标样式，明确告诉用户"这是个还没法打开的替身" */
  .link-mark.alias {
    color: var(--cathaya-muted);
    opacity: 0.85;
    font-size: 0.68em;
    font-style: italic;
    background: var(--cathaya-border);
    border-radius: 3px;
    padding: 0.05em 0.35em;
  }

  /* 断链/循环的整行置灰或标橙 */
  .entry.broken .name {
    color: var(--cathaya-muted);
    font-style: italic;
  }

  .entry.loop .name {
    color: var(--cathaya-warning);
  }

  .checkbox {
    flex-shrink: 0;
    margin-right: 0.4rem;
    cursor: pointer;
    accent-color: var(--cathaya-accent);
  }

  .checkbox:disabled {
    cursor: default;
    opacity: 0.4;
  }
</style>
