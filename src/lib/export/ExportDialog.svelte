<!--
  ExportDialog.svelte — 导出 PDF 的预览 + 模板选择弹窗

  流程：选模板（实时预览排版效果）→ 导出 → 系统打印面板
  （在面板左下角「PDF → 存储为 PDF」即可选择保存位置）→ 完成提示。
-->
<script lang="ts">
  import { templates, parseFrontMatter } from "./templates";
  import { buildExportHtml } from "./exportPdf";

  let {
    visible,
    markdown,
    filePath,
    onClose,
    onExport,
  }: {
    visible: boolean;
    markdown: string;
    filePath: string;
    onClose: () => void;
    onExport: (html: string) => void;
  } = $props();

  // 每次打开重置选中：md front matter 写了 template 就默认它，否则第一个
  let selected = $state(templates[0].id);
  $effect(() => {
    if (visible) {
      const { meta } = parseFrontMatter(markdown);
      selected = templates.some((t) => t.id === meta.template)
        ? (meta.template ?? templates[0].id)
        : templates[0].id;
    }
  });

  // 预览 HTML 跟着选中模板走（切模板实时刷新）
  let previewHtml = $derived(buildExportHtml(markdown, filePath, selected));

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

      <!-- 模板选择（标签式，切换实时预览） -->
      <div class="tpl-tabs" role="tablist">
        {#each templates as t}
          <button
            class="tpl-tab"
            class:active={selected === t.id}
            role="tab"
            aria-selected={selected === t.id}
            title={t.desc}
            onclick={() => (selected = t.id)}
          >
            {t.name}
          </button>
        {/each}
      </div>

      <!-- 排版预览 -->
      <div class="preview-wrap">
        {#key selected}
          <iframe
            class="preview-frame"
            srcdoc={previewHtml}
            title="导出预览"
          ></iframe>
        {/key}
      </div>

      <div class="guide">
        点击「导出 PDF…」后，在系统打印面板左下角选择
        <strong>「PDF → 存储为 PDF」</strong>，即可选择保存位置。
      </div>

      <footer class="export-foot">
        <button class="cancel" onclick={onClose}>取消</button>
        <button class="primary" onclick={() => onExport(previewHtml)}>
          导出 PDF…
        </button>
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
    padding-top: 8vh;
    z-index: 1000;
  }

  .export-dialog {
    width: 760px;
    max-width: 94vw;
    max-height: 86vh;
    display: flex;
    flex-direction: column;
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

  .tpl-tabs {
    display: flex;
    gap: 0.3rem;
    padding: 0.6rem 1rem 0;
  }

  .tpl-tab {
    padding: 0.3rem 0.9rem;
    background: transparent;
    border: 1px solid var(--cathaya-border);
    border-radius: 4px;
    font: inherit;
    font-size: 0.8rem;
    color: var(--cathaya-muted);
    cursor: pointer;
  }

  .tpl-tab:hover {
    color: var(--cathaya-fg);
    background: var(--cathaya-border);
  }

  .tpl-tab.active {
    background: var(--cathaya-accent);
    border-color: var(--cathaya-accent);
    color: white;
  }

  .preview-wrap {
    flex: 1;
    min-height: 0;
    margin: 0.7rem 1rem 0;
    border: 1px solid var(--cathaya-border);
    border-radius: 6px;
    overflow: hidden;
    background: #ffffff;
  }

  .preview-frame {
    width: 100%;
    height: 100%;
    border: none;
    display: block;
    background: #ffffff;
  }

  .guide {
    margin: 0.6rem 1rem 0;
    font-size: 0.78rem;
    color: var(--cathaya-muted);
    line-height: 1.6;
  }

  .guide strong {
    color: var(--cathaya-fg);
    font-weight: 600;
  }

  .export-foot {
    display: flex;
    justify-content: flex-end;
    align-items: center;
    gap: 0.6rem;
    padding: 0.7rem 1rem;
  }

  .export-foot button {
    padding: 0.32rem 1rem;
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
