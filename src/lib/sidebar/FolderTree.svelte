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
  import { doDragMoveTo } from "./dragMove";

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
    // 新建文件走和顶部 ＋ 完全一样的路径：开一个内存草稿，光标落在标题上，
    // 写了才落盘。区别只是 pendingDir 指向这个文件夹。
    // （原来是先在侧栏弹一个输入框要名字，确定后还要等文件创建+打开，中间会闪一下。）
    if (type === "file") {
      newTab(null, { pendingDir: parent });
      return;
    }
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

  // ===== 侧边栏内拖拽移动（PRD §3.1.3-A ②）=====
  //
  // 只用 HTML5 拖拽事件 + 组件内状态，不落全局监听：
  // - `dragFrom` 只在 dragstart 里写，所以「从访达拖文件进来」永远命中不了落点
  //   逻辑（那种拖拽交给 fileopen.ts 的窗口级 drop，不能被这里吞掉）。
  // - 落点判定是纯函数 planSidebarMove（dragMove.ts），这里只管事件和高亮。
  // - 顶层导入文件夹不可拖：拖它等于改导入清单，语义超出「移动」。
  let dragFrom = $state<string | null>(null);
  let dropTarget = $state<string | null>(null);

  function canDragRow(item: FlatRow): boolean {
    return !item.isTopLevel && !item.path.startsWith("__");
  }

  function onDragStart(e: DragEvent, path: string) {
    dragFrom = path;
    dropTarget = null;
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = "move";
      // 自定义类型：只给同应用内的落点认。不写 text/plain，
      // 免得拖到别的 app 里变成一段没用的路径文本。
      e.dataTransfer.setData("application/x-cathaya-sidebar", path);
    }
  }

  function onDragOverDir(e: DragEvent, dirPath: string) {
    if (!dragFrom) return; // 外部拖拽（访达文件）不拦
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
    dropTarget = dirPath;
  }

  function onDragLeaveDir(dirPath: string) {
    if (dropTarget === dirPath) dropTarget = null;
  }

  function endDrag() {
    dragFrom = null;
    dropTarget = null;
  }

  async function onDropDir(e: DragEvent, targetDir: string) {
    const from = dragFrom;
    // 外部拖拽（访达里的文件）不拦：那种拖拽归窗口级的文件拖入处理
    if (!from) return;
    e.preventDefault();
    endDrag();
    await doDragMoveTo(from, targetDir);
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
        <div class="entry creating" style="padding-left: calc(0.5rem + {indent}rem);">
          {#if selection.folders.mode}
            <input
              type="checkbox"
              class="checkbox"
              checked={false}
              disabled
            />
          {/if}
          <span class="icon">
            <Icon name={creating?.type === "dir" ? "folder-closed" : "document"} size={14} />
          </span>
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
          style="padding-left: calc(0.5rem + {indent}rem);"
          title={item.error}
        >
          <Icon name="warning" size={14} class="icon" />
          <span class="name">{item.name}</span>
        </div>
      {:else if item.isTopLevel}
        {#if renaming === item.path}
          <div class="root-header renaming" style="padding-left: 0.5rem;">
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
            <span class="icon"><Icon name="folder-closed" size={14} /></span>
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
            class:drop-target={dropTarget === item.path}
            style="padding-left: 0.5rem;"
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
            ondragover={(e) => onDragOverDir(e, item.path)}
            ondragleave={() => onDragLeaveDir(item.path)}
            ondrop={(e) => void onDropDir(e, item.path)}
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
            <span class="icon">
              <Icon name={isExpanded ? "folder-open" : "folder-closed"} size={14} />
            </span>
            <span class="root-name">{baseName(item.path)}</span>
          </button>
        {/if}
      {:else if item.isDir}
        {#if renaming === item.path}
          <div class="entry renaming" style="padding-left: calc(0.5rem + {indent}rem);">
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
            <span class="icon"><Icon name="folder-closed" size={14} /></span>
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
            class:drop-target={dropTarget === item.path}
            draggable={canDragRow(item)}
            style="padding-left: calc(0.5rem + {indent}rem);"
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
            ondragstart={(e) => onDragStart(e, item.path)}
            ondragover={(e) => onDragOverDir(e, item.path)}
            ondragleave={() => onDragLeaveDir(item.path)}
            ondrop={(e) => void onDropDir(e, item.path)}
            ondragend={endDrag}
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
            <!-- 不再用折叠箭头：图标本身就是状态（开盖 = 展开，合上 = 折叠）。
                 少一个控件，层级反而更清楚——作者 2026-12-08 的要求。 -->
            <span class="icon">
              <Icon name={isExpanded ? "folder-open" : "folder-closed"} size={14} />
            </span>
            <span class="name">{item.name}</span>
            {@render linkMark(item)}
          </button>
        {/if}
      {:else}
        {#if renaming === item.path}
          <div class="entry renaming" style="padding-left: calc(0.5rem + {indent}rem);">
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
            <Icon name="document" size={14} class="icon" />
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
            draggable={canDragRow(item)}
            style="padding-left: calc(0.5rem + {indent}rem);"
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
            ondragstart={(e) => onDragStart(e, item.path)}
            ondragend={endDrag}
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
            <span class="icon"><Icon name="document" size={14} /></span>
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
    font-size: var(--cathaya-fs-13);
    font-weight: 500;
    color: var(--cathaya-fg);
    /* 不要 text-transform: uppercase —— 文件夹名是用户真实的文件名，
       memory 和 Memory 是两个不同的东西，强行转大写是在篡改用户的数据展示 */
    letter-spacing: 0;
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
  }

  .root-header.current-file {
    background: var(--cathaya-selection);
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
    font-size: var(--cathaya-fs-13);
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

  /* 与「最近」列表同一套：选中 = 浅强调底，无竖线、不反白 */
  .entry.selected,
  .entry.selected:hover,
  .entry.current-file,
  .entry.current-file:hover,
  .root-header.selected,
  .root-header.selected:hover {
    background: var(--cathaya-selection);
    color: inherit;
  }

  .entry.selected:hover,
  .entry.current-file:hover {
    background: var(--cathaya-selection-strong);
  }

  .entry.on-path .name {
    font-weight: 600;
  }

  /* 拖拽落点高亮（PRD §3.1.3-A ②）：用现有的 selection/accent 变量，
     不引新颜色。虚线框比实心底更明确——它表达的是「松手会落到这里」，
     不是「这个文件夹被选中了」。 */
  .entry.drop-target,
  .root-header.drop-target {
    background: var(--cathaya-selection);
    outline: 1.5px dashed var(--cathaya-accent);
    outline-offset: -1.5px;
  }

  /* WKWebView 里 <button draggable="true"> 不会自己开始拖拽，
     要显式声明（TabBar 用的是 div，没这个坑）。 */
  .entry[draggable="true"] {
    -webkit-user-drag: element;
  }

  /* 图标槽：固定宽度 + 居中，让文件夹图标与文件图标在同一垂直线上，
     也让「文件夹」这类分组标题的箭头能和它们对得上 */
  .icon {
    width: 1rem;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    margin-right: 0.35rem;
    flex-shrink: 0;
    color: var(--cathaya-muted);
  }

  /* 展开的文件夹稍微实一点，闭合的淡一点——只靠图形区分，不靠颜色 */
  .entry.dir .icon {
    color: var(--cathaya-muted);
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
