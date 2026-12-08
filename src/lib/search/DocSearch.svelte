<!--
  DocSearch.svelte — 页面内搜索条（⌘F）。

  和 QuickOpen（⌘P，搜文件名）、CommandPalette（⌘⇧P，搜命令）的分工：
  这个搜的是**当前打开的这一篇文档里的文字**。

  为什么是右上角的悬浮条而不是居中遮罩：
    搜索的时候用户要一边输关键词一边看文档里高亮跳到哪了。居中遮罩会把
    文档挡住，那就自相矛盾了。所以做成不挡正文的小条，贴在 ⋯ 菜单下面。

  高亮和跳转的实现在 searchHighlight.ts（ProseMirror Decoration）。
-->
<script lang="ts">
  import { untrack } from "svelte";
  import { fly, fade } from "svelte/transition";
  import { activeEditor } from "../editor/activeEditor.svelte";
  import {
    getSearchState,
    setSearchQuery,
    stepSearch,
    clearSearch,
  } from "../editor/searchHighlight";
  import Icon from "../ui/Icon.svelte";

  let {
    visible,
    focusToken,
    onClose,
  }: { visible: boolean; focusToken: number; onClose: () => void } = $props();

  let query = $state("");
  let inputEl = $state<HTMLInputElement | null>(null);

  /**
   * 命中数 / 当前是第几个。
   *
   * 这里没法直接 $derived(getSearchState(...))：插件状态住在 ProseMirror 里，
   * Svelte 的响应式系统看不见它的变化。所以每次派发搜索操作后手动同步一次
   * 到本地 $state。（文档被编辑导致命中数变化的情况不同步——搜索条开着时
   * 一般不在打字，代价可接受。）
   */
  let total = $state(0);
  let current = $state(0);

  function sync() {
    const ed = activeEditor.editor;
    const st = ed ? getSearchState(ed) : null;
    total = st?.matches.length ?? 0;
    current = total > 0 ? (st?.index ?? 0) + 1 : 0;
  }

  // 打开时（以及搜索条已开着又按了一次 ⌘F 时，靠 focusToken 自增触发）
  // 聚焦并全选已有关键词：再按一次 ⌘F 能直接改词，不用先手动删掉。
  //
  // ⚠️ query 必须用 untrack 读。否则它成了这个 effect 的依赖，每次输入都会重跑，
  // 而重跑就会再执行一次 focus()+select()——用户连打 abc，每打一个字符就被全选，
  // 敲下一个键就把前面整个替换掉，等于搜索框只能打进一个字符。
  // （2026-12-08 用挂载测试实测坐实：连打 abc 后选中长度 3，再敲 d 变成 "d"。
  //   顺带这处也是「每键全文档扫两遍」的来源之一。）
  $effect(() => {
    void focusToken;
    if (!visible) return;
    inputEl?.focus();
    inputEl?.select();
    // 关掉再打开时把上次的关键词重新点亮（只读一次，不建立依赖）
    const q = untrack(() => query);
    if (q) run(q);
  });

  function run(q: string) {
    const ed = activeEditor.editor;
    if (!ed) return;
    setSearchQuery(ed, q);
    sync();
  }

  function step(delta: number) {
    const ed = activeEditor.editor;
    if (!ed) return;
    stepSearch(ed, delta);
    sync();
  }

  function close() {
    const ed = activeEditor.editor;
    // 关闭时清掉高亮，否则文档上会一直留着黄块
    if (ed) clearSearch(ed);
    total = 0;
    current = 0;
    onClose();
  }

  function onKeydown(e: KeyboardEvent) {
    // 别让 ⌘W / ⌘T 之类的全局快捷键在搜索条里穿透
    e.stopPropagation();

    if (e.key === "Escape") {
      e.preventDefault();
      close();
      return;
    }
    // Enter 下一个，⇧Enter 上一个（浏览器和编辑器的通用约定）
    if (e.key === "Enter") {
      e.preventDefault();
      step(e.shiftKey ? -1 : 1);
      return;
    }
  }
</script>

{#if visible}
  <div class="doc-search" role="search" in:fly={{ y: -6, duration: 140 }} out:fade={{ duration: 100 }}>
    <span class="find-icon"><Icon name="search" size={13} /></span>
    <input
      bind:this={inputEl}
      bind:value={query}
      oninput={() => run(query)}
      onkeydown={onKeydown}
      placeholder="在本文中查找"
      aria-label="在本文中查找"
      spellcheck="false"
    />
    <span class="counter" class:none={query !== "" && total === 0}>
      {#if query === ""}
        &nbsp;
      {:else if total === 0}
        无结果
      {:else}
        {current}/{total}
      {/if}
    </span>
    <button
      class="nav"
      onclick={() => step(-1)}
      disabled={total === 0}
      title="上一个 ⇧↩"
      aria-label="上一个"
    >
      <Icon name="chevron-down" size={11} class="flip" />
    </button>
    <button
      class="nav"
      onclick={() => step(1)}
      disabled={total === 0}
      title="下一个 ↩"
      aria-label="下一个"
    >
      <Icon name="chevron-down" size={11} />
    </button>
    <button class="nav" onclick={close} title="关闭 Esc" aria-label="关闭查找">
      <Icon name="xmark" size={11} />
    </button>
  </div>
{/if}

<style>
  .doc-search {
    position: absolute;
    top: 0.5rem;
    right: 3rem; /* 让开右边的 ⋯ 按钮 */
    z-index: 30;
    display: flex;
    align-items: center;
    gap: 0.3rem;
    padding: 0.25rem 0.35rem;
    background: var(--cathaya-surface);
    border-radius: 8px;
    box-shadow: var(--cathaya-shadow-1);
  }

  .find-icon {
    display: inline-flex;
    color: var(--cathaya-muted);
    padding-left: 0.15rem;
  }

  input {
    /* 固定 160px 长关键词会被裁；给一点弹性但不顶开右侧计数器 */
    width: clamp(160px, 24vw, 320px);
    background: none;
    border: none;
    outline: none;
    font: inherit;
    font-size: var(--cathaya-fs-13);
    color: var(--cathaya-fg);
  }

  input::placeholder {
    color: var(--cathaya-muted);
  }

  .counter {
    flex-shrink: 0;
    min-width: 3.2rem;
    text-align: right;
    font-size: var(--cathaya-fs-12);
    font-variant-numeric: tabular-nums;
    color: var(--cathaya-muted);
  }

  .counter.none {
    color: var(--cathaya-danger);
  }

  .nav {
    width: 22px;
    height: 22px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: none;
    border: none;
    border-radius: 5px;
    color: var(--cathaya-muted);
    cursor: pointer;
  }

  .nav:hover:not(:disabled) {
    background: var(--cathaya-hover);
    color: var(--cathaya-fg);
  }

  .nav:disabled {
    opacity: 0.35;
    cursor: default;
  }

  /* 「上一个」用的是同一个 chevron 图标翻过来，不必再画一个 */
  :global(.doc-search .flip) {
    transform: rotate(180deg);
  }
</style>
