<!--
  ExportDialog.svelte — 导出 PDF 的模板选择弹窗
-->
<script lang="ts">
  import { templates } from "./templates";

  let {
    visible,
    defaultTemplate,
    onClose,
    onExport,
  }: {
    visible: boolean;
    defaultTemplate?: string;
    onClose: () => void;
    onExport: (templateId: string) => void;
  } = $props();

  // md front matter 里写了 template 就默认选中它，否则第一个。
  // 每次打开时重置（$state 初始化只算一次，二次打开不同文件要重新算）
  let selected = $state(templates[0].id);
  $effect(() => {
    if (visible) {
      selected = templates.some((t) => t.id === defaultTemplate)
        ? (defaultTemplate ?? templates[0].id)
        : templates[0].id;
    }
  });

  function handleKeydown(e: KeyboardEvent) {
    e.stopPropagation();
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    }
  }
</script>

{#if visible}
  <div
    class="export-backdrop"
    role="presentation"
    onclick={onClose}
    onkeydown={handleKeydown}
  >
    <div
      class="export-dialog"
      onclick={(e) => e.stopPropagation()}
      onkeydown={handleKeydown}
      role="dialog"
      aria-modal="true"
      aria-label="导出 PDF"
      tabindex="-1"
    >
      <header class="export-head">
        <span class="title">导出 PDF</span>
        <span class="hint">Esc</span>
      </header>

      <p class="preamble">
        选择排版模板，然后在弹出的系统打印面板里选「存为 PDF」。模板可用 md
        文件头 front matter 指定（<code>---\ntemplate: 模板id\n---</code>）。
      </p>

      <div class="tpl-list">
        {#each templates as t}
          <label class="tpl" class:active={selected === t.id}>
            <input type="radio" bind:group={selected} value={t.id} />
            <span class="tpl-text">
              <span class="tpl-name">{t.name}</span>
              <span class="tpl-desc">{t.desc}</span>
            </span>
          </label>
        {/each}
      </div>

      <footer class="export-foot">
        <button class="cancel" onclick={onClose}>取消</button>
        <button class="primary" onclick={() => onExport(selected)}>导出…</button>
      </footer>
    </div>
  </div>
{/if}

<style>
  .export-backdrop {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.4);
    display: flex;
    align-items: flex-start;
    justify-content: center;
    padding-top: 14vh;
    z-index: 1000;
  }

  .export-dialog {
    width: 480px;
    max-width: 92vw;
    background: var(--cathaya-surface);
    border: 1px solid var(--cathaya-border);
    border-radius: 8px;
    box-shadow: 0 8px 32px rgba(0, 0, 0, 0.3);
    overflow: hidden;
    outline: none;
  }

  .export-head {
    display: flex;
    align-items: center;
    padding: 0.7rem 1rem;
    border-bottom: 1px solid var(--cathaya-border);
  }

  .export-head .title {
    flex: 1;
    font-weight: 600;
    font-size: 0.95rem;
    color: var(--cathaya-fg);
  }

  .export-head .hint {
    font-family: "SF Mono", Menlo, monospace;
    font-size: 0.7rem;
    color: var(--cathaya-muted);
    border: 1px solid var(--cathaya-border);
    border-radius: 3px;
    padding: 0.05rem 0.3rem;
  }

  .preamble {
    margin: 0.9rem 1rem 0.5rem;
    font-size: 0.78rem;
    color: var(--cathaya-muted);
    line-height: 1.6;
  }

  .preamble code {
    font-family: "SF Mono", Menlo, monospace;
    font-size: 0.72rem;
    background: var(--cathaya-border);
    border-radius: 3px;
    padding: 0.05em 0.3em;
  }

  .tpl-list {
    padding: 0.3rem 1rem 0.8rem;
    display: flex;
    flex-direction: column;
    gap: 0.35rem;
  }

  .tpl {
    display: flex;
    gap: 0.5rem;
    align-items: flex-start;
    padding: 0.55rem 0.6rem;
    border-radius: 6px;
    cursor: pointer;
  }

  .tpl:hover {
    background: var(--cathaya-border);
  }

  .tpl.active {
    background: var(--cathaya-border);
  }

  .tpl input {
    margin-top: 0.15rem;
    accent-color: var(--cathaya-accent);
  }

  .tpl-text {
    display: flex;
    flex-direction: column;
    gap: 0.1rem;
    min-width: 0;
  }

  .tpl-name {
    font-size: 0.88rem;
    color: var(--cathaya-fg);
  }

  .tpl-desc {
    font-size: 0.75rem;
    color: var(--cathaya-muted);
    line-height: 1.45;
  }

  .export-foot {
    display: flex;
    justify-content: flex-end;
    gap: 0.6rem;
    padding: 0.6rem 1rem;
    border-top: 1px solid var(--cathaya-border);
  }

  .export-foot button {
    padding: 0.3rem 1rem;
    border-radius: 4px;
    font: inherit;
    font-size: 0.82rem;
    cursor: pointer;
  }

  .cancel {
    background: transparent;
    border: 1px solid var(--cathaya-border);
    color: var(--cathaya-fg);
  }

  .cancel:hover {
    background: var(--cathaya-border);
  }

  .primary {
    background: var(--cathaya-accent);
    border: none;
    color: white;
  }

  .primary:hover {
    opacity: 0.85;
  }
</style>
