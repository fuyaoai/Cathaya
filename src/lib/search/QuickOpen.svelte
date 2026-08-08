<!--
  QuickOpen.svelte
  ⌘P 全局搜索遮罩（Spotlight 风格）
  P3 范围：文件名 fuzzy 匹配
-->
<script lang="ts">
  import { onMount } from "svelte";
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

  type Result = {
    name: string;
    path: string;
    parentName: string;
    score: number;
  };

  let allFiles = $state<Result[]>([]);
  let loading = $state(false);

  // 加载所有 sidebar 文件夹下的 .md 文件名
  $effect(() => {
    if (!visible) return;
    loadAllFiles();
  });

  async function loadAllFiles() {
    loading = true;
    const files: Result[] = [];
    for (const folder of sidebar.folders) {
      await collectFiles(folder, folder.split("/").pop() || folder, files);
    }
    allFiles = files;
    loading = false;
    selectedIndex = 0;
  }

  async function collectFiles(
    dir: string,
    parentName: string,
    out: Result[],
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

  let filtered = $derived.by(() => {
    if (!query.trim()) {
      // 无 query：按时间倒序（先简单：按 parentName 分组）
      return allFiles.slice(0, 30);
    }
    const scored = allFiles
      .map((f) => ({ ...f, score: fuzzyScore(f.name, query) }))
      .filter((f) => f.score >= 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 30);
    return scored;
  });

  // 选中索引
  $effect(() => {
    if (selectedIndex >= filtered.length) {
      selectedIndex = Math.max(0, filtered.length - 1);
    }
  });

  function highlight(text: string, query: string): string {
    if (!query) return text;
    const idx = text.toLowerCase().indexOf(query.toLowerCase());
    if (idx < 0) return text;
    return (
      text.substring(0, idx) +
      "<mark>" +
      text.substring(idx, idx + query.length) +
      "</mark>" +
      text.substring(idx + query.length)
    );
  }

  function selectResult(idx: number) {
    const r = filtered[idx];
    if (!r) return;
    openFileInTab(r.path);
    onClose();
  }

  function handleKeydown(e: KeyboardEvent) {
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      selectedIndex = Math.min(filtered.length - 1, selectedIndex + 1);
      scrollIntoView();
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      selectedIndex = Math.max(0, selectedIndex - 1);
      scrollIntoView();
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      selectResult(selectedIndex);
      return;
    }
  }

  function scrollIntoView() {
    // 简单粗暴：直接找 active 项
    setTimeout(() => {
      const el = document.querySelector(".quick-open-result.active");
      if (el) el.scrollIntoView({ block: "nearest" });
    }, 0);
  }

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
        <span class="icon">🔍</span>
        <input
          bind:this={inputEl}
          bind:value={query}
          type="text"
          placeholder="搜索文件名…"
          onkeydown={handleKeydown}
        />
        <span class="hint">Esc</span>
      </div>

      <div class="results">
        {#if loading}
          <div class="status">加载中…</div>
        {:else if filtered.length === 0}
          <div class="status">
            {#if allFiles.length === 0}
              请先在侧边栏添加文件夹
            {:else}
              没有匹配的文件
            {/if}
          </div>
        {:else}
          {#each filtered as r, i (r.path)}
            <button
              class="quick-open-result"
              class:active={i === selectedIndex}
              onclick={() => selectResult(i)}
              onmouseenter={() => (selectedIndex = i)}
            >
              <span class="file-icon">📄</span>
              <span class="file-info">
                <span class="file-name">{@html highlight(r.name, query)}</span>
                <span class="file-parent">{r.parentName}</span>
              </span>
            </button>
          {/each}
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

  .search-bar .icon {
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
    gap: 0.6rem;
  }

  .quick-open-result.active {
    background: var(--cathaya-accent);
    color: white;
  }

  .file-icon {
    flex-shrink: 0;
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

  .quick-open-result.active .file-name :global(mark) {
    background: rgba(255, 255, 255, 0.3);
    color: white;
  }

  .file-parent {
    font-size: 0.7rem;
    color: var(--cathaya-muted);
  }

  .quick-open-result.active .file-parent {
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
