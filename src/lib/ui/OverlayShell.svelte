<!--
  OverlayShell.svelte — 模态浮层的公共外壳（M2.5 结构清理）。

  四个浮层（⌘P 快速打开 / ⌘⇧P 命令面板 / 设置 / 导出 PDF）共用的东西全部收在这里：
  遮罩 + 居中面板 + 出入场动效 + 点外部关闭。此前这套结构在四个组件里各复制一份
  （连阴影、圆角、内边距都各写各的），改一次观感要改四处。

  各浮层的差异通过 props 表达：宽度、最大高度、aria 标签；
  键盘处理（Esc 等）由调用方通过 onkeydown 传入，挂在外壳的面板上——
  焦点在面板内任何位置时都能收到。
-->
<script lang="ts">
  import { fade, fly } from "svelte/transition";
  import type { Snippet } from "svelte";

  let {
    open,
    onClose,
    onkeydown,
    ariaLabel,
    width = 560,
    maxHeight = "76vh",
    children,
  }: {
    open: boolean;
    onClose: () => void;
    onkeydown?: (e: KeyboardEvent) => void;
    ariaLabel: string;
    width?: number;
    maxHeight?: string;
    children: Snippet;
  } = $props();
</script>

{#if open}
  <div
    class="overlay-backdrop"
    onclick={onClose}
    role="presentation"
    transition:fade={{ duration: 120 }}
  >
    <div
      class="overlay-panel"
      style="width: {width}px; max-height: {maxHeight};"
      onclick={(e) => e.stopPropagation()}
      {onkeydown}
      role="dialog"
      aria-modal="true"
      aria-label={ariaLabel}
      tabindex="-1"
      transition:fly={{ y: 10, duration: 180 }}
    >
      {@render children()}
    </div>
  </div>
{/if}

<style>
  .overlay-backdrop {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.4);
    display: flex;
    align-items: flex-start;
    justify-content: center;
    padding-top: 11vh;
    z-index: 1000;
  }

  .overlay-panel {
    max-width: 92vw;
    display: flex;
    flex-direction: column;
    background: var(--cathaya-surface);
    border: 1px solid var(--cathaya-border);
    border-radius: 10px;
    box-shadow: var(--cathaya-shadow-3);
    overflow: hidden;
    outline: none;
  }
</style>
