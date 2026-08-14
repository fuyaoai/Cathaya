<!--
  QuickOpen.svelte
  ⌘P 全局搜索遮罩（Spotlight 风格）
  P3 范围：文件名 fuzzy 匹配
-->
<script lang="ts">
  import { onDestroy } from "svelte";
  import { invoke } from "@tauri-apps/api/core";
  import { sidebar, listDir, type DirEntry } from "../stores/sidebar.svelte";
  import { openFileInTab } from "../stores/tabs.svelte";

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

  // 加载所有 sidebar 文件夹下的 .md 文件名。
  // loadAllFiles 是异步递归，快速开合面板时会有多次遍历同时在飞，
  // 用 loadSeq 只认最新那一次：旧遍历结束时不覆盖 allFiles、不碰 loading。
  let loadSeq = 0;
  $effect(() => {
    if (!visible) return;
    loadAllFiles();
  });

  async function loadAllFiles() {
    const mySeq = ++loadSeq;
    loading = true;
    const files: FileResult[] = [];
    for (const folder of sidebar.folders) {
      await collectFiles(folder, folder.split("/").pop() || folder, files);
      if (mySeq !== loadSeq) return; // 面板已重开，这份遍历作废
    }
    if (mySeq !== loadSeq) return;
    allFiles = files;
    loading = false;
    selectedIndex = 0;
  }

  async function collectFiles(
    dir: string,
    parentName: string,
    out: FileResult[],
  ) {
    try {
      const listing = await listDir(dir);
      for (const entry of listing.entries) {
        if (entry.is_dir) {
          await collectFiles(entry.path, entry.name, out);
        } else if (
          entry.extension === "md" ||
          entry.extension === "markdown" ||
          entry.extension === "mdx"
        ) {
          out.push({
            name: entry.name,
            path: entry.path,
            parentName,
            score: 0,
          });
        }
      }
    } catch (e) {
      // 跳过无法读取的文件夹
    }
  }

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
          limit: 30,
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

  // 文件名匹配结果
  let fileMatches = $derived.by(() => {
    if (!query.trim()) return allFiles.slice(0, 30);
    return allFiles
      .map((f) => ({ ...f, score: fuzzyScore(f.name, query) }))
      .filter((f) => f.score >= 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 20);
  });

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
   * 键盘导航用的一份扁平结果：文件名组在前、内容组在后。
   * 上下键 / Enter 都走这个数组，selectedIndex 就是它的下标。
   */
  type FlatMatch =
    | { kind: "file"; r: FileResult }
    | { kind: "content"; r: ContentResult };

  let combined = $derived.by<FlatMatch[]>(() => {
    const out: FlatMatch[] = [];
    for (const r of fileMatches) out.push({ kind: "file", r });
    for (const r of contentMatches) out.push({ kind: "content", r });
    return out;
  });

  // 文件名组在 combined 里的长度（内容组按钮算全局索引时要用）
  let fileGroupLen = $derived(fileMatches.length);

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

{#if visible}
  <div
    class="quick-open-backdrop"
    onclick={onClose}
    onkeydown={handleKeydown}
    role="presentation"
  >
    <div
      class="quick-open"
      onclick={(e) => e.stopPropagation()}
      onkeydown={handleKeydown}
      role="dialog"
      aria-modal="true"
      tabindex="-1"
    >
      <div class="search-bar">
        <span class="search-icon">🔍</span>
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
        {#if loading}
          <div class="status">加载中…</div>
        {:else if fileMatches.length === 0 && contentMatchesByFile.length === 0}
          <div class="status">
            {#if allFiles.length === 0}
              请先在侧边栏添加文件夹
            {:else if contentLoading}
              搜索中…
            {:else}
              没有匹配的文件
            {/if}
          </div>
        {:else}
          <!-- 文件名匹配 -->
          {#if fileMatches.length > 0}
            <div class="result-group">
              <div class="group-label">文件名</div>
              {#each fileMatches as r, i (r.path)}
                <button
                  class="quick-open-result"
                  class:active={i === selectedIndex}
                  data-qo-index={i}
                  onclick={() => selectFileResult(r)}
                  onmouseenter={() => (selectedIndex = i)}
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
        {/if}
      </div>

      <div class="footer">
        <span><kbd>↑</kbd> <kbd>↓</kbd> 选择</span>
        <span><kbd>↵</kbd> 打开</span>
        <span><kbd>esc</kbd> 关闭</span>
      </div>
    </div>
  </div>
{/if}

<style>
  .quick-open-backdrop {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.4);
    display: flex;
    align-items: flex-start;
    justify-content: center;
    padding-top: 12vh;
    z-index: 1000;
  }

  .quick-open {
    width: 580px;
    max-width: 90vw;
    max-height: 70vh;
    background: var(--cathaya-surface);
    border: 1px solid var(--cathaya-border);
    border-radius: 8px;
    box-shadow: 0 8px 32px rgba(0, 0, 0, 0.3);
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }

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
    font-size: 1rem;
    font: inherit;
  }

  .search-bar input::placeholder {
    color: var(--cathaya-muted);
  }

  .search-bar .hint {
    font-size: 0.7rem;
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
    font-size: 0.85rem;
  }

  .result-group {
    padding: 0.2rem 0;
  }

  .result-group:not(:first-child) {
    border-top: 1px solid var(--cathaya-border);
  }

  .group-label {
    font-size: 0.65rem;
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
  }

  .quick-open-result:hover,
  .quick-open-result.active {
    background: var(--cathaya-accent);
    color: white;
  }

  .file-info {
    flex: 1;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }

  .file-name {
    font-size: 0.9rem;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .file-name :global(mark) {
    background: #fff3a3;
    color: inherit;
    padding: 0 1px;
  }

  .quick-open-result:hover .file-name :global(mark),
  .quick-open-result.active .file-name :global(mark) {
    background: rgba(255, 255, 255, 0.3);
    color: white;
  }

  .file-parent {
    font-size: 0.7rem;
    color: var(--cathaya-muted);
  }

  .quick-open-result:hover .file-parent {
    color: rgba(255, 255, 255, 0.7);
  }

  .file-snippet {
    font-size: 0.75rem;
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
    font-size: 0.7rem;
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
