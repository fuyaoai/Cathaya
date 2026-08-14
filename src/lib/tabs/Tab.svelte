<!--
  Tab.svelte
  单个标签
-->
<script lang="ts">
  import type { Tab } from "../stores/tabs.svelte";
  import { closeTab, activateTab } from "../stores/tabs.svelte";
  import Icon from "../ui/Icon.svelte";

  let {
    tab,
    active,
    onContextMenu,
  }: {
    tab: Tab;
    active: boolean;
    onContextMenu: (e: MouseEvent) => void;
  } = $props();

  function handleClick(e: MouseEvent) {
    if (e.button === 1) {
      // 中键 = 关闭
      e.preventDefault();
      void closeTab(tab.id);
    } else {
      void activateTab(tab.id);
    }
  }

  // 鼠标点 × 和键盘敲回车都走这里，所以只要 Event 的 stopPropagation，
  // 不要收窄成 MouseEvent。
  function handleClose(e: Event) {
    e.stopPropagation();
    void closeTab(tab.id);
  }

  function handleAuxClick(e: MouseEvent) {
    if (e.button === 1) {
      e.preventDefault();
      void closeTab(tab.id);
    }
  }
</script>

<button
  class="tab"
  class:active
  onclick={handleClick}
  onauxclick={handleAuxClick}
  oncontextmenu={(e) => {
    e.preventDefault();
    onContextMenu(e);
  }}
  title={tab.path || "未命名"}
>
  <span class="icon">
    <Icon name={tab.path ? "document" : "pencil"} size={13} />
  </span>
  <span class="title">{tab.title}</span>
  {#if tab.dirty}
    <span class="dirty-dot" title="未保存">●</span>
  {/if}
  <span
    class="close"
    onclick={handleClose}
    onkeydown={(e) => {
      // 这个 × 有 tabindex="0"，键盘能聚焦到它——但只挂 onclick 的话
      // 聚焦上去按回车/空格什么也不会发生，等于「看得见摸不着」。
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        e.stopPropagation();
        handleClose(e);
      }
    }}
    onmousedown={(e) => e.stopPropagation()}
    role="button"
    tabindex="0"
    title="关闭"
  >
    ×
  </span>
</button>

<style>
  .tab {
    display: flex;
    align-items: center;
    gap: 0.4rem;
    padding: 0.3rem 0.7rem;
    background: transparent;
    border: none;
    border-right: 1px solid var(--cathaya-border);
    color: var(--cathaya-muted);
    font-size: 0.8rem;
    cursor: pointer;
    max-width: 220px;
    min-width: 80px;
    position: relative;
    height: 100%;
    -webkit-app-region: no-drag;
  }

  .tab:hover {
    background: var(--cathaya-border);
    color: var(--cathaya-fg);
  }

  .tab.active {
    background: var(--cathaya-bg);
    color: var(--cathaya-fg);
    border-bottom: 2px solid var(--cathaya-accent);
  }

  .icon {
    flex-shrink: 0;
    font-size: 0.85em;
  }

  .title {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    flex: 1;
    text-align: left;
  }

  .dirty-dot {
    color: #d97706;
    font-size: 0.7em;
    flex-shrink: 0;
  }

  .close {
    flex-shrink: 0;
    width: 16px;
    height: 16px;
    display: flex;
    align-items: center;
    justify-content: center;
    border-radius: 3px;
    font-size: 0.9em;
    color: var(--cathaya-muted);
  }

  .close:hover {
    background: var(--cathaya-border);
    color: var(--cathaya-fg);
  }

  .tab.active .close:hover {
    background: var(--cathaya-accent);
    color: white;
  }
</style>
