<!--
  通用虚拟滚动列表。

  为什么自己写：
  - 不需要引入第三方依赖（避免许可证/包体积风险）
  - 行高固定，实现很轻
  - 只渲染可视区 + 上下各 overscan 行

  用法：
    <VirtualList items={rows} rowHeight={28} let:item let:index>
      <MyRow {item} {index} />
    </VirtualList>
-->
<script lang="ts" generics="T">
  import type { Snippet } from "svelte";
  import { flip } from "svelte/animate";
  import { autoHideScrollbar } from "../actions/scrollbarAutoHide";

  let {
    items,
    rowHeight,
    overscan = 10,
    getKey = null,
    children,
  }: {
    items: T[];
    rowHeight: number;
    overscan?: number;
    /**
     * 行的稳定 key（如 path）。传了之后，列表重排时 Svelte 会移动 DOM 节点，
     * 配合下面的 animate:flip，卡片是「滑」到新位置而不是内容原地互换；
     * 不传退回按 index（行为与旧版一致：重排 = 内容原地换，视觉上生硬）。
     */
    getKey?: ((item: T) => string | number) | null;
    children: Snippet<[T, number]>;
  } = $props();

  let scrollEl = $state<HTMLDivElement | null>(null);
  let scrollTop = $state(0);
  let clientHeight = $state(0);

  // 列表容器尺寸变化（比如另一个 pane 展开/折叠挤压了它）时，重算可视区高度。
  // 否则 clientHeight 只在滚动时更新，容器一变形就白屏，直到用户手动滚一下。
  let ro: ResizeObserver | null = null;
  $effect(() => {
    const el = scrollEl;
    if (!el) return;
    ro = new ResizeObserver(() => {
      clientHeight = el.clientHeight;
    });
    ro.observe(el);
    clientHeight = el.clientHeight;
    return () => {
      ro?.disconnect();
      ro = null;
    };
  });

  let totalHeight = $derived(items.length * rowHeight);

  let startIdx = $derived.by(() => {
    const idx = Math.floor(scrollTop / rowHeight) - overscan;
    return Math.max(0, idx);
  });

  let endIdx = $derived.by(() => {
    const idx = Math.ceil((scrollTop + clientHeight) / rowHeight) + overscan;
    return Math.min(items.length - 1, idx);
  });

  let visibleItems = $derived.by(() => {
    const out: { item: T; index: number }[] = [];
    for (let i = startIdx; i <= endIdx; i += 1) {
      out.push({ item: items[i], index: i });
    }
    return out;
  });

  let offsetY = $derived(startIdx * rowHeight);

  let rafId: number | null = null;
  function onScroll() {
    if (!scrollEl) return;
    if (rafId !== null) return;
    rafId = requestAnimationFrame(() => {
      rafId = null;
      if (!scrollEl) return;
      scrollTop = scrollEl.scrollTop;
      clientHeight = scrollEl.clientHeight;
    });
  }
</script>

<div
  bind:this={scrollEl}
  class="virtual-list scrollbar-auto-hide"
  onscroll={onScroll}
  role="list"
  use:autoHideScrollbar
>
  <div class="virtual-list-spacer" style="height: {totalHeight}px;">
    <div
      class="virtual-list-window"
      style="transform: translateY({offsetY}px);"
    >
      {#each visibleItems as { item, index } (getKey ? getKey(item) : index)}
        <div
          class="virtual-list-row"
          style="height: {rowHeight}px;"
          animate:flip={{ duration: 220 }}
        >
          {@render children(item, index)}
        </div>
      {/each}
    </div>
  </div>
</div>

<style>
  .virtual-list {
    height: 100%;
    overflow-y: auto;
    overflow-x: hidden;
    position: relative;
  }

  .virtual-list-spacer {
    position: relative;
    width: 100%;
  }

  .virtual-list-window {
    position: absolute;
    left: 0;
    right: 0;
    top: 0;
    will-change: transform;
  }

  .virtual-list-row {
    box-sizing: border-box;
    width: 100%;
  }
</style>
