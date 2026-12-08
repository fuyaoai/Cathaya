<!--
  QuickOpen.svelte
  ⌘P 全局搜索遮罩（Spotlight 风格）。
  候选文件清单由后端 list_all_files 一次返回（递归在 Rust 里，
  替代旧版「每个目录发一次 list_dir」的遍历）；空查询显示最近打开
  （PRD C.4），最近列表里的孤立文件也参与非空搜索。
-->
<script lang="ts">
  import { onDestroy } from "svelte";
  import { invoke } from "@tauri-apps/api/core";
  import { sidebar } from "../stores/sidebar.svelte";
  import { openFileInTab } from "../stores/tabs.svelte";
  import { pickAndAddFolder as pickAndAddFolderDialog } from "../dialogs";
  import OverlayShell from "../ui/OverlayShell.svelte";
  import Icon from "../ui/Icon.svelte";

  let {
    visible = false,
    onClose,
  }: {
    visible?: boolean;
    onClose: () => void;
  } = $props();

  let query = $state("");
  let inputEl: HTMLInputElement | null = $state(null);
  let selectedIndex = $state(0);

  type FileResult = {
    name: string;
    path: string;
    parentName: string;
    score: number;
  };

  type ContentResult = {
    path: string;
    name: string;
    line_number: number;
    snippet: string;
  };

  let allFiles = $state<FileResult[]>([]);
  let contentResults = $state<ContentResult[]>([]);
  let loading = $state(false);
  let contentLoading = $state(false);

  // 候选文件清单：后端一次返回全部可打开文件（md/markdown/mdx/html/htm/pdf），
  // 递归、忽略目录、防链接环都在 Rust 侧（cathaya-core list_files_in_dirs）。
  // loadSeq 只认最新那一次：快速开合面板时旧请求作废。
  let loadSeq = 0;
  $effect(() => {
    if (!visible) return;
    loadAllFiles();
  });

  async function loadAllFiles() {
    const mySeq = ++loadSeq;
    loading = true;
    try {
      const items = sidebar.folders.length
        ? await invoke<{ name: string; path: string; parent: string }[]>(
            "list_all_files",
            { folders: [...sidebar.folders] },
          )
        : [];
      if (mySeq !== loadSeq) return;
      allFiles = items.map((it) => ({
        name: it.name,
        path: it.path,
        parentName: it.parent,
        score: 0,
      }));
    } catch {
      if (mySeq !== loadSeq) return;
      allFiles = [];
    } finally {
      if (mySeq === loadSeq) loading = false;
    }
  }

  // 分页：文件匹配和内容匹配各有一个显示上限，结果触底后出现「显示更多」。
  // 内容搜索的 limit 走 contentLimit（后端支持 limit 参数，返回即截断）；
  // 文件匹配是全量算完再 slice，所以 fileLimit 只影响显示。
  let fileLimit = $state(30);
  let contentLimit = $state(30);
  // 加载更多时 +1，让内容搜索的 $effect 重新跑一遍（effect 依赖它）
  let moreTick = $state(0);

  // 内容搜索：query 变化时防抖调用后端。
  // 竞态保护：invoke 是异步的，快速改关键词时旧请求可能比新请求后返回，
  // 不拦的话旧结果会覆盖新结果（跟 cathaya.svelte 的 loadGeneration 同理）。
  // searchSeq 只认最新一次请求，过期的返回直接丢弃。
  let searchTimeout: ReturnType<typeof setTimeout> | null = null;
  let searchSeq = 0;

  // 面板组件常驻（visible 只切 #if），卸载只发生在 app 销毁时；
  // 但 timer 里挂着 invoke，销毁时清掉，别让野调用留在半路上。
  onDestroy(() => {
    if (searchTimeout) clearTimeout(searchTimeout);
    searchSeq++; // 让在飞的旧请求作废
  });
  $effect(() => {
    void moreTick; // 加载更多时重跑
    const q = query.trim();
    if (searchTimeout) clearTimeout(searchTimeout);
    if (!q) {
      searchSeq++; // 让还在飞的旧请求全部作废
      contentResults = [];
      contentLoading = false;
      return;
    }
    contentLoading = true;
    const mySeq = ++searchSeq;
    searchTimeout = setTimeout(async () => {
      try {
        const results = await invoke<ContentResult[]>("search_content", {
          folders: sidebar.folders,
          query: q,
          limit: contentLimit,
        });
        if (mySeq !== searchSeq) return;
        contentResults = results;
      } catch {
        if (mySeq !== searchSeq) return;
        contentResults = [];
      }
      if (mySeq === searchSeq) contentLoading = false;
    }, 300);
  });

  // 空态：搜索面板里直接导入文件夹，不用关掉面板回侧边栏
  async function pickAndAddFolder() {
    const added = await pickAndAddFolderDialog();
    if (added) loadAllFiles();
  }

  // 「显示更多」按钮的出现条件：任一组的显示数已经触顶，且后面可能还有
  function loadMore() {
    fileLimit += 20;
    contentLimit += 20;
    moreTick++;
  }

  // fuzzy 匹配
  function fuzzyScore(text: string, query: string): number {
    if (!query) return 0;
    const t = text.toLowerCase();
    const q = query.toLowerCase();

    // 完全匹配 → 最高
    if (t === q) return 1000;
    // 开头匹配 → 次高
    if (t.startsWith(q)) return 500;
    // 包含 → 中
    const idx = t.indexOf(q);
    if (idx >= 0) return 200 - idx;

    // fuzzy: 每个字符按顺序出现
    let ti = 0;
    let qi = 0;
    let score = 0;
    let lastMatch = -2;
    while (ti < t.length && qi < q.length) {
      if (t[ti] === q[qi]) {
        // 连续匹配加分
        if (ti === lastMatch + 1) {
          score += 10;
        } else {
          score += 1;
        }
        lastMatch = ti;
        qi++;
      }
      ti++;
    }
    if (qi < q.length) return -1; // 没匹配完
    return score;
  }

  // 空查询显示「最近打开」（PRD C.4）：不用等文件清单加载完，也不用打字。
  const RECENT_LIMIT = 10;

  let recentMatches = $derived.by<FileResult[]>(() => {
    if (query.trim()) return [];
    return sidebar.recent.slice(0, RECENT_LIMIT).map((r) => ({
      name: r.name,
      path: r.path,
      parentName: "最近打开",
      score: 0,
    }));
  });

  // 非空查询的候选集 = 已导入文件夹的文件 + 最近列表里的孤立文件。
  // 后者不在任何已导入文件夹里，旧版永远搜不到（PRD C.4 记录的缺口）。
  let candidates = $derived.by<FileResult[]>(() => {
    if (sidebar.recent.length === 0) return allFiles;
    const known = new Set(allFiles.map((f) => f.path));
    const extra = sidebar.recent
      .filter((r) => !known.has(r.path))
      .map((r) => ({ name: r.name, path: r.path, parentName: "最近", score: 0 }));
    return [...allFiles, ...extra];
  });

  // 文件名匹配结果
  let fileMatches = $derived.by(() => {
    if (!query.trim()) return [];
    return candidates
      .map((f) => ({ ...f, score: fuzzyScore(f.name, query) }))
      .filter((f) => f.score >= 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, fileLimit);
  });

  // 还有更多可加载：文件侧显示数触顶且全量还有，或内容侧触顶（后端截断）
  let hasMore = $derived(
    (fileMatches.length >= fileLimit && candidates.length > fileLimit) ||
      contentResults.length >= contentLimit,
  );

  // 内容匹配：按文件去重，只取每个文件的第一条匹配
  let contentMatchesByFile = $derived(() => {
    const seen = new Set<string>();
    const out: ContentResult[] = [];
    for (const r of contentResults) {
      if (!seen.has(r.path)) {
        seen.add(r.path);
        out.push(r);
      }
    }
    return out;
  });

  let contentMatches = $derived(contentMatchesByFile());

  /**
   * 键盘导航用的一份扁平结果：最近组 → 文件名组 → 内容组。
   * 上下键 / Enter 都走这个数组，selectedIndex 就是它的下标。
   */
  type FlatMatch =
    | { kind: "file"; r: FileResult }
    | { kind: "content"; r: ContentResult };

  let combined = $derived.by<FlatMatch[]>(() => {
    const out: FlatMatch[] = [];
    for (const r of recentMatches) out.push({ kind: "file", r });
    for (const r of fileMatches) out.push({ kind: "file", r });
    for (const r of contentMatches) out.push({ kind: "content", r });
    return out;
  });

  // 最近组在 combined 里的长度（文件名组算全局索引时要用）
  let recentLen = $derived(recentMatches.length);
  // 文件名组之前的结果数（内容组按钮算全局索引时要用）
  let fileGroupLen = $derived(recentLen + fileMatches.length);

  /**
   * 高亮命中词。**必须先转义再拼 HTML**——文件名和文件内容来自磁盘，
   * 里面可以合法地含有 `<` `>` `"`（macOS 文件名不禁这些字符）。
   * 直接拼原文本再 {@html} 的话，一个叫 `x<img src="https://…">.md` 的文件
   * 或一段含 HTML 的内容就能往面板里注入任意标记；CSP 挡得住 script，
   * 但 img-src 放行了 https，等于给"零网络"的 app 开了一条外传通道。
   */
  function escapeHtml(s: string): string {
    return s
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function highlight(text: string, query: string): string {
    if (!query) return escapeHtml(text);
    const t = text.toLowerCase();
    const q = query.toLowerCase();
    const idx = t.indexOf(q);
    if (idx < 0) return escapeHtml(text);
    return (
      escapeHtml(text.substring(0, idx)) +
      "<mark>" +
      escapeHtml(text.substring(idx, idx + query.length)) +
      "</mark>" +
      escapeHtml(text.substring(idx + query.length))
    );
  }

  function selectFileResult(r: FileResult) {
    openFileInTab(r.path);
    onClose();
  }

  function selectContentResult(r: ContentResult) {
    openFileInTab(r.path);
    onClose();
  }

  function selectMatch(m: FlatMatch) {
    openFileInTab(m.r.path);
    onClose();
  }

  function handleKeydown(e: KeyboardEvent) {
    // 挡住全局快捷键（⌘W / ⌘T / ⌘1-9…）在遮罩打开时穿透到 window
    e.stopPropagation();
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (combined.length > 0) selectedIndex = (selectedIndex + 1) % combined.length;
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      if (combined.length > 0) {
        selectedIndex = (selectedIndex - 1 + combined.length) % combined.length;
      }
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      const m = combined[selectedIndex] ?? combined[0];
      if (m) selectMatch(m);
      return;
    }
  }

  // 选中项变化时滚到可见区（结果面板可能很高，键盘走到屏幕外要跟上）
  $effect(() => {
    const el = document.querySelector<HTMLElement>(
      `[data-qo-index="${selectedIndex}"]`,
    );
    if (el) el.scrollIntoView({ block: "nearest" });
  });

  // 打字后结果变少时，把选中下标钳回有效范围
  $effect(() => {
    if (selectedIndex >= combined.length) {
      selectedIndex = Math.max(0, combined.length - 1);
    }
  });

  $effect(() => {
    if (visible && inputEl) {
      inputEl.focus();
      query = "";
      selectedIndex = 0;
    }
  });
</script>

<OverlayShell
  open={visible}
  onClose={onClose}
  onkeydown={handleKeydown}
  ariaLabel="快速打开"
  width={600}
  maxHeight="70vh"
>
  <div class="search-bar">
    <span class="search-icon"><Icon name="search" size={14} /></span>
    <input
      bind:this={inputEl}
      bind:value={query}
      type="text"
      placeholder="搜索文件名或内容…"
      onkeydown={handleKeydown}
    />
    <span class="hint">Esc</span>
  </div>

      <div class="results">
        {#if !query.trim() && recentMatches.length > 0}
          <!-- 空查询：最近打开（PRD C.4）。不用等文件清单、也不用打字 -->
          <div class="result-group">
            <div class="group-label">最近打开</div>
            {#each recentMatches as r, i (r.path)}
              <button
                class="quick-open-result"
                class:active={i === selectedIndex}
                data-qo-index={i}
                onclick={() => selectFileResult(r)}
                onmouseenter={() => (selectedIndex = i)}
              >
                <span class="file-info">
                  <span class="file-name">{r.name}</span>
                  <span class="file-parent">{r.parentName}</span>
                </span>
              </button>
            {/each}
          </div>
        {:else if loading && !query.trim()}
          <div class="status">加载中…</div>
        {:else if fileMatches.length === 0 && contentMatches.length === 0}
          <!-- 注意：这里必须是 contentMatches（去重后的数组）。
               旧版写的是 contentMatchesByFile.length——那是个函数的 length（形参数量，恒为 0），
               导致「文件名没命中、只有内容命中」时会误显示空态，内容结果永远出不来。 -->
          {#if candidates.length === 0 && !query.trim()}
            <div class="empty-action">
              <p class="status">还没有可搜索的文件夹</p>
              <button class="empty-btn" onclick={() => void pickAndAddFolder()}>
                导入文件夹…
              </button>
            </div>
          {:else if contentLoading}
            <div class="status">搜索中…</div>
          {:else}
            <div class="status">没有匹配的文件</div>
          {/if}
        {:else}
          <!-- 文件名匹配 -->
          {#if fileMatches.length > 0}
            <div class="result-group">
              <div class="group-label">文件名</div>
              {#each fileMatches as r, i (r.path)}
                <button
                  class="quick-open-result"
                  class:active={recentLen + i === selectedIndex}
                  data-qo-index={recentLen + i}
                  onclick={() => selectFileResult(r)}
                  onmouseenter={() => (selectedIndex = recentLen + i)}
                >
                  <span class="file-info">
                    <span class="file-name">{@html highlight(r.name, query)}</span>
                    <span class="file-parent">{r.parentName}</span>
                  </span>
                </button>
              {/each}
            </div>
          {/if}
          <!-- 内容匹配 -->
          {#if contentMatches.length > 0}
            <div class="result-group">
              <div class="group-label">内容</div>
              {#each contentMatches as r, i (r.path)}
                <button
                  class="quick-open-result"
                  class:active={fileGroupLen + i === selectedIndex}
                  data-qo-index={fileGroupLen + i}
                  onclick={() => selectContentResult(r)}
                  onmouseenter={() => (selectedIndex = fileGroupLen + i)}
                >
                  <span class="file-info">
                    <span class="file-name">{@html highlight(r.name, query)}</span>
                    <span class="file-snippet">{@html highlight(r.snippet, query)}</span>
                  </span>
                </button>
              {/each}
            </div>
          {/if}
          {#if hasMore}
            <button class="load-more" onclick={loadMore}>显示更多结果</button>
          {/if}
        {/if}
      </div>

      <div class="footer">
        <span><kbd>↑</kbd> <kbd>↓</kbd> 选择</span>
        <span><kbd>↵</kbd> 打开</span>
        <span><kbd>esc</kbd> 关闭</span>
      </div>
</OverlayShell>

<style>
  .search-bar {
    display: flex;
    align-items: center;
    padding: 0.8rem 1rem;
    border-bottom: 1px solid var(--cathaya-border);
    gap: 0.6rem;
  }

  .search-bar .search-icon {
    color: var(--cathaya-muted);
  }

  .search-bar input {
    flex: 1;
    background: none;
    border: none;
    outline: none;
    color: var(--cathaya-fg);
    font-size: var(--cathaya-fs-16);
    font: inherit;
  }

  .search-bar input::placeholder {
    color: var(--cathaya-muted);
  }

  .search-bar .hint {
    font-size: var(--cathaya-fs-11);
    color: var(--cathaya-muted);
    padding: 0.1rem 0.4rem;
    background: var(--cathaya-border);
    border-radius: 3px;
  }

  .results {
    flex: 1;
    overflow-y: auto;
    padding: 0.3rem 0;
  }

  .status {
    padding: 1.5rem 1rem;
    text-align: center;
    color: var(--cathaya-muted);
    font-size: var(--cathaya-fs-13);
  }

  .empty-action {
    padding: 1.5rem 1rem;
    text-align: center;
  }

  .empty-action .status {
    padding: 0 0 0.8rem;
  }

  .empty-btn {
    padding: 0.35rem 1rem;
    background: transparent;
    border: 1px solid var(--cathaya-accent);
    color: var(--cathaya-accent);
    border-radius: 4px;
    font: inherit;
    font-size: var(--cathaya-fs-13);
    cursor: pointer;
  }

  .empty-btn:hover {
    background: var(--cathaya-accent-fill);
    color: white;
  }

  .load-more {
    display: block;
    margin: 0.4rem auto 0.6rem;
    padding: 0.3rem 1.2rem;
    background: transparent;
    border: 1px solid var(--cathaya-border);
    border-radius: 4px;
    font: inherit;
    font-size: var(--cathaya-fs-13);
    color: var(--cathaya-muted);
    cursor: pointer;
    transition: background-color var(--cathaya-motion-fast) ease;
  }

  .load-more:hover {
    background: var(--cathaya-border);
    color: var(--cathaya-fg);
  }

  .result-group {
    padding: 0.2rem 0;
  }

  .result-group:not(:first-child) {
    border-top: 1px solid var(--cathaya-border);
  }

  .group-label {
    font-size: var(--cathaya-fs-11);
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--cathaya-muted);
    padding: 0.3rem 1rem 0.1rem;
  }

  .quick-open-result {
    display: flex;
    align-items: center;
    width: 100%;
    background: none;
    border: none;
    padding: 0.4rem 1rem;
    color: var(--cathaya-fg);
    cursor: pointer;
    text-align: left;
    font: inherit;
    transition: background-color var(--cathaya-motion-fast) ease;
  }

  .quick-open-result:hover,
  .quick-open-result.active {
    background: var(--cathaya-accent-fill);
    color: white;
  }

  .file-info {
    flex: 1;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }

  .file-name {
    font-size: var(--cathaya-fs-15);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .file-name :global(mark),
  .file-snippet :global(mark) {
    /* 走 token：亮色实黄、暗色半透明黄——此前硬编码 #fff3a3，
       暗色下浅黄底配浅灰字几乎不可读 */
    background: var(--cathaya-mark-bg);
    color: inherit;
    padding: 0 1px;
    border-radius: 2px;
  }

  .quick-open-result:hover .file-name :global(mark),
  .quick-open-result.active .file-name :global(mark) {
    background: rgba(255, 255, 255, 0.3);
    color: white;
  }

  .file-parent {
    font-size: var(--cathaya-fs-11);
    color: var(--cathaya-muted);
  }

  .quick-open-result:hover .file-parent {
    color: rgba(255, 255, 255, 0.7);
  }

  .file-snippet {
    font-size: var(--cathaya-fs-12);
    color: var(--cathaya-muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    margin-top: 0.1rem;
  }

  .quick-open-result:hover .file-snippet {
    color: rgba(255, 255, 255, 0.7);
  }

  .footer {
    display: flex;
    gap: 1rem;
    padding: 0.5rem 1rem;
    border-top: 1px solid var(--cathaya-border);
    font-size: var(--cathaya-fs-11);
    color: var(--cathaya-muted);
  }

  .footer kbd {
    display: inline-block;
    padding: 0 0.3rem;
    background: var(--cathaya-border);
    border-radius: 3px;
    font-family: inherit;
    margin-right: 0.2rem;
  }
</style>
