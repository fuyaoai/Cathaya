<!--
  TabBar.svelte
  多标签栏：横向滚动 + 拖拽重排
-->
<script lang="ts">
  import { tabs, activateTab, newTab, closeOtherTabs, reorderTabs } from "../stores/tabs.svelte";
  import Tab from "./Tab.svelte";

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
</script>

<div class="tab-bar">
  <div class="tabs-scroll">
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
        <Tab {tab} active={tab.id === tabs.activeId} index={i} />
      </div>
    {/each}
  </div>
  <button class="new-tab" onclick={() => newTab()} title="⌘T 新建标签">+</button>
</div>

<style>
  .tab-bar {
    flex-shrink: 0;
    display: flex;
    align-items: stretch;
    height: 32px;
    background: var(--cathaya-surface);
    border-bottom: 1px solid var(--cathaya-border);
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
    background: none;
    border: none;
    border-left: 1px solid var(--cathaya-border);
    color: var(--cathaya-muted);
    font-size: 1.1rem;
    cursor: pointer;
    line-height: 1;
  }

  .new-tab:hover {
    color: var(--cathaya-fg);
    background: var(--cathaya-border);
  }
</style>
