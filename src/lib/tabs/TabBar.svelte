<!--
  TabBar.svelte
  多标签栏：横向滚动 + 拖拽重排
-->
<script lang="ts">
  import {
    tabs,
    activateTab,
    closeTab,
    closeOtherTabs,
    closeTabsToTheRight,
    reorderTabs,
  } from "../stores/tabs.svelte";
  import { createAndOpenNewFile } from "../newFile";
  import ContextMenu from "../sidebar/ContextMenu.svelte";
  import type { MenuItem } from "../sidebar/menu";
  import Tab from "./Tab.svelte";
  import Icon from "../ui/Icon.svelte";

  // 右键菜单状态放在 TabBar 而不是 Tab：同时只该有一个菜单，
  // 而且「关闭右侧」需要知道下标，那是 TabBar 才有的信息。
  let menu = $state<{ x: number; y: number; tabId: string; index: number } | null>(null);

  const menuItems = $derived.by<MenuItem[]>(() => {
    if (!menu) return [];
    const { tabId, index } = menu;
    const hasOthers = tabs.list.length > 1;
    const hasRight = index < tabs.list.length - 1;
    return [
      { label: "关闭", shortcut: "⌘W", onClick: () => void closeTab(tabId) },
      {
        label: "关闭其他",
        disabled: !hasOthers,
        onClick: () => {
          // 「关闭其他」保留的是**激活**标签，所以先把右键的这个激活了
          void (async () => {
            await activateTab(tabId);
            await closeOtherTabs();
          })();
        },
      },
      {
        label: "关闭右侧全部",
        disabled: !hasRight,
        onClick: () => void closeTabsToTheRight(tabId),
      },
    ];
  });

  let dragState = $state<{
    fromIndex: number | null;
    overIndex: number | null;
  }>({ fromIndex: null, overIndex: null });

  function handleDragStart(e: DragEvent, index: number) {
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", String(index));
    }
    dragState.fromIndex = index;
  }

  function handleDragOver(e: DragEvent, index: number) {
    e.preventDefault();
    if (e.dataTransfer) {
      e.dataTransfer.dropEffect = "move";
    }
    dragState.overIndex = index;
  }

  function handleDrop(e: DragEvent, toIndex: number) {
    e.preventDefault();
    const fromIndex = dragState.fromIndex;
    if (fromIndex !== null && fromIndex !== toIndex) {
      reorderTabs(fromIndex, toIndex);
    }
    dragState = { fromIndex: null, overIndex: null };
  }

  function handleDragEnd() {
    dragState = { fromIndex: null, overIndex: null };
  }

  /**
   * macOS 滚轮默认不滚横向列表：把纵向滚动量转成横向。
   *
   * 为什么是 action 而不是 onwheel：Svelte 5 移除了事件修饰符（只剩 |capture），
   * 而 Svelte 对 wheel 事件默认走 passive 监听——passive 下 preventDefault 无效，
   * 滚动会同时触发页面纵向滚动。action 里手动 addEventListener 带
   * `{ passive: false }`，才能既滚标签栏又拦住页面滚动。
   */
  function horizontalWheel(node: HTMLElement) {
    function onWheel(e: WheelEvent) {
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        node.scrollLeft += e.deltaY;
        e.preventDefault();
      }
    }
    node.addEventListener("wheel", onWheel, { passive: false });
    return {
      destroy() {
        node.removeEventListener("wheel", onWheel);
      },
    };
  }
</script>

<div class="tab-bar">
  <div
    class="tabs-scroll"
    use:horizontalWheel
  >
    {#each tabs.list as tab, i (tab.id)}
      <div
        class="tab-wrap"
        class:dragging={dragState.fromIndex === i}
        class:over={dragState.overIndex === i && dragState.fromIndex !== i}
        draggable="true"
        role="presentation"
        ondragstart={(e) => handleDragStart(e, i)}
        ondragover={(e) => handleDragOver(e, i)}
        ondrop={(e) => handleDrop(e, i)}
        ondragend={handleDragEnd}
      >
        <Tab
          {tab}
          active={tab.id === tabs.activeId}
          onContextMenu={(e) =>
            (menu = { x: e.clientX, y: e.clientY, tabId: tab.id, index: i })}
        />
      </div>
    {/each}
  </div>
  <button class="new-tab" onclick={() => void createAndOpenNewFile()} title="⌘T 新建标签">
    <Icon name="plus" size={14} />
  </button>
</div>

{#if menu}
  <ContextMenu
    x={menu.x}
    y={menu.y}
    items={menuItems}
    onClose={() => (menu = null)}
  />
{/if}

<style>
  /* 和背景同色、无边框：整个窗口是"一整块"，标签栏不该在顶栏和正文之间
     再切一刀。哪个标签是当前的，靠 Tab.svelte 里的选中样式表达。 */
  .tab-bar {
    flex-shrink: 0;
    display: flex;
    align-items: stretch;
    height: 32px;
    background: transparent;
    overflow: hidden;
    -webkit-app-region: no-drag;
  }

  .tabs-scroll {
    flex: 1;
    display: flex;
    overflow-x: auto;
    overflow-y: hidden;
  }

  .tabs-scroll::-webkit-scrollbar {
    height: 0;
  }

  .tab-wrap {
    flex-shrink: 0;
    display: flex;
  }

  .tab-wrap.dragging {
    opacity: 0.4;
  }

  .tab-wrap.over {
    border-left: 2px solid var(--cathaya-accent);
  }

  .new-tab {
    flex-shrink: 0;
    width: 32px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: none;
    border: none;
    border-radius: 6px;
    color: var(--cathaya-muted);
    cursor: pointer;
    transition:
      background-color var(--cathaya-motion-fast) ease,
      color var(--cathaya-motion-fast) ease;
  }

  .new-tab:hover {
    color: var(--cathaya-fg);
    background: var(--cathaya-hover);
  }

  .new-tab:active {
    transform: scale(0.92);
  }
</style>
