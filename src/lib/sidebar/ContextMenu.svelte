<!--
  ContextMenu.svelte
  通用右键菜单。用在最近列表 / 文件夹 / 文件上。

  两个不显然的设计：

  1. `shortcut` 只是**提示文字**，不绑按键。真正的快捷键在各自的容器上监听。
     菜单里显示它是为了教用户——第一次靠菜单，第二次就用键盘了。

  2. `alt` 变体：按住 ⌥ 时某一项会原地换成另一项（PRD §3.1.3-A ①：
     「移到废纸篓」按住 ⌥ 变「永久删除」）。这是 macOS 系统菜单的惯用手法，
     好处是危险操作藏起来但不多占一行。菜单打开期间要实时跟随 ⌥ 的按下/松开，
     所以这里自己监听 keydown/keyup，不能只看打开时那一下的 event.altKey。
-->
<script lang="ts">
  import { fade } from "svelte/transition";
  import type { MenuEntry, MenuItem } from "./menu";

  let {
    x,
    y,
    items,
    onClose,
  }: {
    x: number;
    y: number;
    items: MenuItem[];
    onClose: () => void;
  } = $props();

  let altDown = $state(false);
  let menuEl = $state<HTMLDivElement | null>(null);

  // 菜单尺寸得等挂载后才知道。量到之后再决定要不要翻到鼠标的另一侧，
  // 免得在屏幕右下角弹出时被裁掉一半。
  let measured = $state<{ w: number; h: number } | null>(null);

  $effect(() => {
    if (!menuEl || measured) return;
    const r = menuEl.getBoundingClientRect();
    measured = { w: r.width, h: r.height };
  });

  const MARGIN = 8;

  let pos = $derived.by(() => {
    if (!measured) return { left: x, top: y };
    const left =
      x + measured.w + MARGIN > window.innerWidth
        ? Math.max(MARGIN, x - measured.w)
        : x;
    const top =
      y + measured.h + MARGIN > window.innerHeight
        ? Math.max(MARGIN, window.innerHeight - measured.h - MARGIN)
        : y;
    return { left, top };
  });

  function resolve(item: MenuEntry) {
    if (altDown && item.alt) {
      return {
        label: item.alt.label,
        onClick: item.alt.onClick,
        danger: item.alt.danger,
        shortcut: item.alt.shortcut,
      };
    }
    return {
      label: item.label,
      onClick: item.onClick,
      danger: item.danger,
      shortcut: item.shortcut,
    };
  }

  function handleItemClick(item: MenuItem) {
    if (item.type === "separator" || item.disabled) return;
    resolve(item).onClick();
    onClose();
  }
</script>

<svelte:window
  onclick={onClose}
  onkeydown={(e) => {
    if (e.key === "Escape") onClose();
    if (e.key === "Alt") altDown = true;
  }}
  onkeyup={(e) => {
    if (e.key === "Alt") altDown = false;
  }}
  onblur={() => (altDown = false)}
/>

<div
  bind:this={menuEl}
  class="context-menu"
  style="left: {pos.left}px; top: {pos.top}px;"
  transition:fade={{ duration: 80 }}
  onclick={(e) => e.stopPropagation()}
  onkeydown={(e) => e.stopPropagation()}
  oncontextmenu={(e) => e.preventDefault()}
  role="menu"
  tabindex="-1"
>
  {#each items as item, i (i)}
    {#if item.type === "separator"}
      <div class="separator"></div>
    {:else}
      {@const v = resolve(item)}
      <button
        class="item"
        class:danger={v.danger}
        onclick={() => handleItemClick(item)}
        role="menuitem"
        disabled={item.disabled}
      >
        <span class="label">{v.label}</span>
        {#if v.shortcut}
          <span class="shortcut">{v.shortcut}</span>
        {/if}
      </button>
    {/if}
  {/each}
</div>

<style>
  .context-menu {
    position: fixed;
    z-index: 9999;
    min-width: 200px;
    background: var(--cathaya-surface);
    border: 1px solid var(--cathaya-border);
    border-radius: 6px;
    box-shadow: var(--cathaya-shadow-2);
    padding: 4px;
    font-size: var(--cathaya-fs-13);
    outline: none;
  }

  .item {
    display: flex;
    align-items: center;
    gap: 1.2rem;
    width: 100%;
    text-align: left;
    background: none;
    border: none;
    padding: 0.35rem 0.7rem;
    color: var(--cathaya-fg);
    cursor: pointer;
    border-radius: 4px;
    font: inherit;
    transition: background-color var(--cathaya-motion-fast) ease;
  }

  .label {
    flex: 1;
    white-space: nowrap;
  }

  .shortcut {
    flex-shrink: 0;
    font-family: "SF Mono", Menlo, monospace;
    font-size: var(--cathaya-fs-12);
    color: var(--cathaya-muted);
  }

  .item:hover:not(:disabled) {
    background: var(--cathaya-accent-fill);
    color: white;
  }

  .item:hover:not(:disabled) .shortcut {
    color: rgba(255, 255, 255, 0.75);
  }

  .item.danger {
    color: var(--cathaya-danger);
  }

  .item.danger:hover:not(:disabled) {
    background: var(--cathaya-danger-solid);
    color: white;
  }

  .item:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }

  .separator {
    height: 1px;
    background: var(--cathaya-border);
    margin: 4px 0;
  }
</style>
