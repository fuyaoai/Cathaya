<!--
  OutlinePanel.svelte — 右侧文档大纲（H1–H3，点击跳转）。

  跳转只滚动、不碰选区/文档：点大纲只是「把标题滚到眼前」，光标该在哪还在哪，
  所以不调 setTextSelection/focus，只用 view.nodeDOM(pos).scrollIntoView()
  （和 searchHighlight.ts 同一个路子）。不置脏、不保存。
  展开状态由 App.svelte 的 ⋯ 菜单持有（仅内存，重启默认关）。
-->
<script lang="ts">
  import { activeEditor } from "./activeEditor.svelte";
  import { extractOutline, headingJumpPositions } from "./outline";
  import Icon from "../ui/Icon.svelte";

  let { markdown, onClose }: { markdown: string; onClose: () => void } = $props();
  let entries = $derived(extractOutline(markdown));

  // 对齐优先级：index+level+文字（两边顺序一致）→ level+文字（setext / 引用块
  // 内标题会让序列错位）→ index+level（源码比文档旧）。文字相等只作命中条件、
  // 不单独当门禁：显示文字经 inlineText 净化，与编辑器 textContent 有过出入。
  function jump(index: number) {
    const editor = activeEditor.editor;
    const entry = entries[index];
    if (!editor || !entry) return;
    const heads = headingJumpPositions(editor.state.doc);
    const at = heads[index];
    const head =
      at && at.level === entry.level && at.text === entry.text
        ? at
        : (heads.find((h) => h.level === entry.level && h.text === entry.text) ??
          (at && at.level === entry.level ? at : undefined));
    if (!head) return;
    (editor.view.nodeDOM(head.pos) as HTMLElement | null)?.scrollIntoView({
      block: "start",
    });
  }
</script>

<aside class="outline-panel" aria-label="文档大纲">
  <div class="outline-head">
    <span>大纲</span>
    <button class="outline-close" onclick={onClose} title="关闭大纲" aria-label="关闭大纲">
      <Icon name="xmark" size={11} />
    </button>
  </div>
  {#if entries.length === 0}
    <p class="outline-empty">还没有标题</p>
  {:else}
    <ul class="outline-list">
      {#each entries as entry, i (entry.line)}
        <li class="outline-item level-{entry.level}">
          <button class="outline-link" onclick={() => jump(i)} title={entry.text}>
            {entry.text}
          </button>
        </li>
      {/each}
    </ul>
  {/if}
</aside>

<style>
  /* 固定 220px、不压缩：正文让出这 220px（.cathaya-content 是 flex） */
  .outline-panel {
    flex: 0 0 220px;
    width: 220px;
    display: flex;
    flex-direction: column;
    min-height: 0;
    background: var(--cathaya-surface);
    border-left: 1px solid var(--cathaya-border);
  }
  .outline-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0.5rem 0.5rem 0.5rem 0.75rem;
    color: var(--cathaya-faint);
    font-size: var(--cathaya-fs-11);
    letter-spacing: 0.04em;
  }
  .outline-close {
    width: 20px;
    height: 20px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: none;
    border: none;
    border-radius: 5px;
    color: var(--cathaya-faint);
    cursor: pointer;
  }
  .outline-close:hover {
    background: var(--cathaya-hover);
    color: var(--cathaya-fg);
  }
  .outline-list {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    margin: 0;
    padding: 0 0.4rem 0.75rem;
    list-style: none;
  }
  .outline-link {
    display: block;
    width: 100%;
    padding: 0.2rem 0.35rem;
    background: none;
    border: none;
    border-radius: 5px;
    color: var(--cathaya-muted);
    font: inherit;
    font-size: var(--cathaya-fs-12);
    line-height: 1.45;
    text-align: left;
    cursor: pointer;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  /* 三档缩进：层级靠缩进和字号，不靠颜色 */
  .level-1 > .outline-link {
    color: var(--cathaya-fg);
    font-size: var(--cathaya-fs-13);
    font-weight: 600;
  }
  .level-2 > .outline-link {
    padding-left: 1.05rem;
  }
  .level-3 > .outline-link {
    padding-left: 1.75rem;
    color: var(--cathaya-faint);
  }
  .outline-link:hover {
    background: var(--cathaya-hover);
    color: var(--cathaya-fg);
  }
  .outline-empty {
    margin: 0;
    padding: 0 0.85rem;
    color: var(--cathaya-faint);
    font-size: var(--cathaya-fs-12);
  }
</style>