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
    <span class="dirty-dot" title="未保存"></span>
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
    <Icon name="xmark" size={10} />
  </span>
</button>

<style>
  /* 标签之间不画竖线（顶栏整块无线条）。间距靠 padding，
     当前标签靠 surface 底色 + 圆角"浮起来"，和悬浮侧边栏是同一套语言。 */
  .tab {
    display: flex;
    align-items: center;
    gap: 0.4rem;
    margin: 0.15rem 0.1rem 0;
    padding: 0.3rem 0.7rem;
    background: transparent;
    border: none;
    border-radius: 7px;
    color: var(--cathaya-muted);
    font-size: var(--cathaya-fs-13);
    cursor: pointer;
    max-width: 220px;
    min-width: 80px;
    position: relative;
    -webkit-app-region: no-drag;
    transition:
      background-color var(--cathaya-motion-fast) ease,
      box-shadow var(--cathaya-motion-fast) ease,
      color var(--cathaya-motion-fast) ease;
  }

  .tab:hover {
    background: var(--cathaya-hover);
    color: var(--cathaya-fg);
  }

  .tab.active {
    background: var(--cathaya-surface);
    color: var(--cathaya-fg);
    box-shadow: 0 1px 3px rgba(0, 0, 0, 0.08);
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
    /* 用真圆点而不是文本 ●：字形随字体变，圆点永远正圆 */
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--cathaya-warning);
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
    color: var(--cathaya-muted);
    transition: background-color var(--cathaya-motion-fast) ease;
  }

  .close:hover {
    background: var(--cathaya-border);
    color: var(--cathaya-fg);
  }

  .tab.active .close:hover {
    background: var(--cathaya-accent-fill);
    color: white;
  }
</style>
