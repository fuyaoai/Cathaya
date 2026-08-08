<!--
  FolderTree.svelte
  递归渲染文件夹树。

  两个关键区分：

  1. **顶层导入文件夹 vs 树内子文件夹**（PRD §3.1.3 区域 2）
     顶层的只给「移出侧边栏」，**不给删除**——那是用户自己挑进来的根目录，
     手滑删掉代价太大。子文件夹才给「移到废纸篓」。
     所以「移出侧边栏」和「删除」绝不同时出现在一个菜单里。

  2. **移到废纸篓 vs 永久删除**（PRD D1）
     默认是废纸篓，不弹确认（东西还在，弹窗是噪音）。
     按住 ⌥ 菜单项才变成「永久删除」，那个才弹确认。

  重命名 / 新建一律走内联输入框，不用 prompt()（PRD §3.1.3-A ④ 明令禁止）。
-->
<script lang="ts">
  import { untrack } from "svelte";
  import { writeText } from "@tauri-apps/plugin-clipboard-manager";

  import {
    sidebar,
    listDir,
    toggleExpanded,
    collapseSubtree,
    revealInFinder,
    removeFolder,
    fsVersion,
    baseName,
    type DirListing,
  } from "../stores/sidebar.svelte";
  import { currentFile } from "../stores/cathaya.svelte";
  import { openFileInTab, newTab } from "../stores/tabs.svelte";
  import { settings } from "../stores/settings.svelte";
  import { showToast } from "../stores/toast.svelte";

  import ContextMenu from "./ContextMenu.svelte";
  import InlineInput from "./InlineInput.svelte";
  import FolderTree from "./FolderTree.svelte";
  import { SEP, type MenuItem } from "./menu";
  import {
    doCopy,
    doCreateDir,
    doCreateFile,
    doDeletePermanently,
    doMoveTo,
    doRename,
    doTrash,
  } from "./fileops";

  let {
    rootPath,
    depth = 0,
    isTopLevel = false,
  }: {
    rootPath: string;
    depth?: number;
    isTopLevel?: boolean;
  } = $props();

  let listing = $state<DirListing | null>(null);
  let loading = $state(false);

  // 只有展开的层（以及顶层）才去读磁盘——没展开的不读，这是「文件夹多也不卡」的第一道防线。
  // 依赖 fsVersion.n：任何文件操作都会 ++ 它，这里就重读一次，不用手工到处调 reload。
  //
  // `loading` 那行用 untrack 是必须的，不是洁癖：
  // 裸写 `listing === null` 会让这个 effect **依赖 listing**，而下面 .then 里又要写 listing
  // → 写完立刻把自己重新触发一遍 → 每次加载都白跑第二轮（多一次 IPC）。
  // 这里只是想问一句「现在是不是首次加载」，不想因此建立依赖。
  $effect(() => {
    const shouldLoad = depth === 0 || sidebar.expanded.has(rootPath);
    // 读一下让 Svelte 记录依赖
    void fsVersion.n;
    if (!shouldLoad) return;

    let cancelled = false;
    loading = untrack(() => listing) === null;
    listDir(rootPath)
      .then((l) => {
        if (!cancelled) listing = l;
      })
      .catch((e) => {
        if (!cancelled) listing = { path: rootPath, entries: [], error: String(e) };
      })
      .finally(() => {
        if (!cancelled) loading = false;
      });

    return () => {
      cancelled = true;
    };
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
  //
  // renaming: 正在改名的路径
  // creating: 正在某个目录下新建，type 决定建文件还是文件夹
  let renaming = $state<string | null>(null);
  let creating = $state<{ parent: string; type: "file" | "dir" } | null>(null);

  function startCreate(parent: string, type: "file" | "dir") {
    // 新建的东西要看得见，所以先确保父目录是展开的
    if (!sidebar.expanded.has(parent)) toggleExpanded(parent);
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

  /** 顶层导入文件夹：给「移出侧边栏」，**不给删除** */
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
        // 只是从侧边栏拿掉，磁盘上的文件夹一根头发都不动
        label: "移出侧边栏",
        onClick: () => {
          removeFolder(path);
          showToast(`已移出侧边栏：${baseName(path)}（文件夹本身没动）`);
        },
      },
    ]);
  }

  /** 树内子文件夹：可以删（进废纸篓），但没有「移出侧边栏」这个概念 */
  function subFolderMenu(e: MouseEvent, path: string) {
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

  /**
   * 文件右键。
   * 和「最近」区那份的差别只有一处：这里**没有**「从最近列表移除」，
   * 直接就是删除——因为这两个区是两个概念（用户原话强调过的区分）。
   */
  function fileMenu(e: MouseEvent, path: string) {
    openMenu(e, [
      { label: "打开", onClick: () => void openFileInTab(path) },
      // 单文件模式下不列这一项：那个模式的整个意思就是"不开第二个标签"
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

  // 只显示我们能打开的文本文件，其余（图片、zip…）先不列，避免噪音
  const SHOWN_EXT = new Set(["md", "markdown", "mdx", "txt", "text"]);

  let visibleEntries = $derived(
    (listing?.entries ?? []).filter(
      (en) => en.is_dir || (en.extension !== null && SHOWN_EXT.has(en.extension)),
    ),
  );
</script>

{#if depth === 0}
  <div class="root-header-wrap">
    {#if renaming === rootPath}
      <div class="root-header renaming">
        <span class="icon">📁</span>
        <InlineInput
          initialValue={baseName(rootPath)}
          selectStem={false}
          onCommit={(v) => void commitRename(rootPath, v)}
          onCancel={() => (renaming = null)}
        />
      </div>
    {:else}
      <button
        class="root-header"
        oncontextmenu={(e) =>
          isTopLevel ? topFolderMenu(e, rootPath) : subFolderMenu(e, rootPath)}
        title={rootPath}
      >
        <span class="icon">📁</span>
        <span class="root-name">{baseName(rootPath)}</span>
      </button>
    {/if}
  </div>
{/if}

<ul class="tree" class:has-depth={depth > 0}>
  <!-- 新建的输入框放在列表最前面，一眼能看到 -->
  {#if creating && creating.parent === rootPath}
    <li>
      <div class="entry creating">
        <span class="chevron placeholder">·</span>
        <span class="icon">{creating.type === "dir" ? "📁" : "📄"}</span>
        <InlineInput
          placeholder={creating.type === "dir" ? "文件夹名" : "文件名（默认 .md）"}
          selectStem={false}
          onCommit={(v) => void commitCreate(v)}
          onCancel={() => (creating = null)}
        />
      </div>
    </li>
  {/if}

  {#if loading}
    <li class="hint">加载中…</li>
  {:else if listing?.error}
    <li class="hint error">{listing.error}</li>
  {:else if listing && visibleEntries.length === 0}
    <li class="hint">（空文件夹）</li>
  {:else if listing}
    {#each visibleEntries as entry (entry.path)}
      {@const isExpanded = sidebar.expanded.has(entry.path)}
      <li>
        {#if renaming === entry.path}
          <div class="entry renaming">
            <span class="chevron placeholder">·</span>
            <span class="icon">{entry.is_dir ? "📁" : "📄"}</span>
            <InlineInput
              initialValue={entry.name}
              selectStem={!entry.is_dir}
              onCommit={(v) => void commitRename(entry.path, v)}
              onCancel={() => (renaming = null)}
            />
          </div>
        {:else if entry.is_dir}
          <button
            class="entry dir"
            class:on-path={currentFile.path?.startsWith(entry.path + "/")}
            onclick={() => toggleExpanded(entry.path)}
            oncontextmenu={(e) => subFolderMenu(e, entry.path)}
            onkeydown={(e) => entryKeydown(e, entry.path, true)}
            title={entry.path}
          >
            <span class="chevron">{isExpanded ? "▾" : "▸"}</span>
            <span class="icon">📁</span>
            <span class="name">{entry.name}</span>
          </button>
          {#if isExpanded}
            <FolderTree rootPath={entry.path} depth={depth + 1} />
          {/if}
        {:else}
          <button
            class="entry file"
            class:active={currentFile.path === entry.path}
            onclick={() => void openFileInTab(entry.path)}
            oncontextmenu={(e) => fileMenu(e, entry.path)}
            onkeydown={(e) => entryKeydown(e, entry.path, true)}
            title={entry.path}
          >
            <span class="chevron placeholder">·</span>
            <span class="icon">📄</span>
            <span class="name">{entry.name}</span>
          </button>
        {/if}
      </li>
    {/each}
  {/if}
</ul>

{#if menu.visible}
  <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={closeMenu} />
{/if}

<style>
  .root-header-wrap {
    margin: 0.25rem 0 0.1rem;
  }

  .root-header {
    display: flex;
    align-items: center;
    gap: 0.3rem;
    width: 100%;
    background: none;
    border: none;
    padding: 0.2rem 0.4rem;
    font: inherit;
    font-size: 0.75rem;
    font-weight: 600;
    color: var(--cathaya-muted);
    text-transform: uppercase;
    letter-spacing: 0.04em;
    cursor: pointer;
    border-radius: 4px;
    text-align: left;
  }

  .root-header:hover {
    background: var(--cathaya-border);
    color: var(--cathaya-fg);
  }

  .root-header.renaming {
    cursor: default;
    text-transform: none;
  }

  .root-name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .tree {
    list-style: none;
    padding: 0;
    margin: 0;
  }

  .tree.has-depth {
    padding-left: 0.9rem;
  }

  .entry {
    display: flex;
    align-items: center;
    width: 100%;
    background: none;
    border: none;
    padding: 0.18rem 0.4rem;
    color: var(--cathaya-fg);
    cursor: pointer;
    text-align: left;
    font: inherit;
    border-radius: 4px;
    font-size: 0.85rem;
    line-height: 1.4;
  }

  .entry.renaming,
  .entry.creating {
    cursor: default;
  }

  .entry:not(.renaming):not(.creating):hover {
    background: var(--cathaya-border);
  }

  .entry.active,
  .entry.active:hover {
    background: var(--cathaya-accent);
    color: white;
  }

  /* 当前文件所在的那条路径上的文件夹加粗，方便在深树里定位自己在哪 */
  .entry.on-path .name {
    font-weight: 600;
  }

  .chevron {
    display: inline-block;
    width: 1em;
    font-size: 0.6em;
    color: var(--cathaya-muted);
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

  .hint {
    list-style: none;
    padding: 0.25rem 0.8rem;
    font-size: 0.8rem;
    color: var(--cathaya-muted);
    font-style: italic;
  }

  .hint.error {
    color: #dc2626;
  }
</style>
