<!--
  CommandPalette.svelte
  ⌘⇧P 命令面板
  P3 简单实现：快捷键 + 几个动作
-->
<script lang="ts">
  import {
    newTab,
    closeOtherTabs,
    closeTab,
    tabs,
  } from "../stores/tabs.svelte";
  import { toggleSidebar } from "../stores/sidebar.svelte";
  import { settings, toggleSetting } from "../stores/settings.svelte";

  let {
    visible = false,
    onClose,
    onShowQuickOpen,
    onShowSettings,
    onShowExport,
  }: {
    visible?: boolean;
    onClose: () => void;
    onShowQuickOpen: () => void;
    onShowSettings: () => void;
    onShowExport: () => void;
  } = $props();

  type Command = {
    id: string;
    label: string;
    shortcut?: string;
    action: () => void;
  };

  let commands: Command[] = $state([]);
  let inputEl: HTMLInputElement | null = $state(null);
  let query = $state("");
  let selectedIndex = $state(0);

  $effect(() => {
    if (!visible) return;
    // 标签相关的命令只在多标签模式下列出——单文件模式下它们没有意义，
    // 列出来会让人以为"点了没反应"。
    const tabCommands: Command[] = settings.useTabs
      ? [
          {
            id: "new-tab",
            label: "新建标签",
            shortcut: "⌘T",
            action: () => newTab(),
          },
          {
            id: "close-tab",
            label: "关闭当前标签",
            shortcut: "⌘W",
            action: () => {
              const active = tabs.list.find((t) => t.id === tabs.activeId);
              if (active) void closeTab(active.id);
            },
          },
          {
            id: "close-others",
            label: "关闭其他标签",
            action: () => void closeOtherTabs(),
          },
        ]
      : [];

    commands = [
      {
        id: "quick-open",
        label: "快速打开文件…",
        shortcut: "⌘P",
        action: () => {
          onClose();
          onShowQuickOpen();
        },
      },
      ...tabCommands,
      {
        id: "toggle-sidebar",
        label: "折叠/展开侧边栏",
        shortcut: "⌘\\",
        action: () => toggleSidebar(),
      },
      {
        id: "settings",
        label: "设置…",
        shortcut: "⌘,",
        action: () => {
          onClose();
          onShowSettings();
        },
      },
      {
        id: "export-pdf",
        label: "导出 PDF…",
        action: () => {
          onClose();
          onShowExport();
        },
      },
      {
        // 这一条是给"想快速对比两种模式"用的，不用绕进设置面板
        id: "toggle-tabs",
        label: settings.useTabs ? "切换到单文件模式" : "切换到多标签模式",
        action: () => toggleSetting("useTabs"),
      },
    ];
  });

  let filtered = $derived.by(() => {
    if (!query.trim()) return commands;
    const q = query.toLowerCase();
    return commands.filter((c) => c.label.toLowerCase().includes(q));
  });

  $effect(() => {
    if (selectedIndex >= filtered.length) {
      selectedIndex = Math.max(0, filtered.length - 1);
    }
  });

  function selectCommand(idx: number) {
    const c = filtered[idx];
    if (!c) return;
    c.action();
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
      selectedIndex = Math.min(filtered.length - 1, selectedIndex + 1);
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      selectedIndex = Math.max(0, selectedIndex - 1);
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      selectCommand(selectedIndex);
      return;
    }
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
        <span class="icon">⌘</span>
        <input
          bind:this={inputEl}
          bind:value={query}
          type="text"
          placeholder="输入命令…"
          onkeydown={handleKeydown}
        />
        <span class="hint">Esc</span>
      </div>

      <div class="results">
        {#if filtered.length === 0}
          <div class="status">没有匹配的命令</div>
        {:else}
          {#each filtered as c, i (c.id)}
            <button
              class="cmd-result"
              class:active={i === selectedIndex}
              onclick={() => selectCommand(i)}
              onmouseenter={() => (selectedIndex = i)}
            >
              <span class="cmd-label">{c.label}</span>
              {#if c.shortcut}
                <kbd class="cmd-shortcut">{c.shortcut}</kbd>
              {/if}
            </button>
          {/each}
        {/if}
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
    width: 480px;
    max-width: 90vw;
    background: var(--cathaya-surface);
    border: 1px solid var(--cathaya-border);
    border-radius: 8px;
    box-shadow: 0 8px 32px rgba(0, 0, 0, 0.3);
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
    font-weight: 700;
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

  .search-bar .hint {
    font-size: 0.7rem;
    color: var(--cathaya-muted);
    padding: 0.1rem 0.4rem;
    background: var(--cathaya-border);
    border-radius: 3px;
  }

  .results {
    max-height: 50vh;
    overflow-y: auto;
    padding: 0.3rem 0;
  }

  .status {
    padding: 1.5rem 1rem;
    text-align: center;
    color: var(--cathaya-muted);
    font-size: 0.85rem;
  }

  .cmd-result {
    display: flex;
    align-items: center;
    justify-content: space-between;
    width: 100%;
    background: none;
    border: none;
    padding: 0.5rem 1rem;
    color: var(--cathaya-fg);
    cursor: pointer;
    text-align: left;
    font: inherit;
  }

  .cmd-result.active {
    background: var(--cathaya-accent);
    color: white;
  }

  .cmd-shortcut {
    font-family: "SF Mono", Menlo, monospace;
    font-size: 0.75rem;
    padding: 0.1rem 0.4rem;
    background: var(--cathaya-border);
    border-radius: 3px;
  }

  .cmd-result.active .cmd-shortcut {
    background: rgba(255, 255, 255, 0.25);
  }
</style>
