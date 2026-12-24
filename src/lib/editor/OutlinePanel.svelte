<!--
  OutlinePanel.svelte — 右侧文档大纲（H1–H3，点击跳转）。

  为什么跳转不碰选区：点一下大纲只是「把那个标题滚到眼前」，用户的光标该在哪
  还在哪。所以这里不调 editor.commands.setTextSelection / focus，只用
  view.nodeDOM(pos).scrollIntoView()——和 searchHighlight.ts 的 scrollToCurrent
  是同一个路子（ProseMirror 的 scrollIntoView() 跟着选区走，不适合）。
  不置脏、不保存：整个交互只有滚动，没有 transaction。

  展开状态不放这里：由 App.svelte 的 ⋯ 菜单持有（仅内存，重启默认关）。
-->
<script lang="ts">
  import { activeEditor } from "./activeEditor.svelte";
  import { extractOutline, headingJumpPositions } from "./outline";
  import Icon from "../ui/Icon.svelte";

  let {
    markdown,
    onClose,
  }: { markdown: string; onClose: () => void } = $props();

  // 大纲跟着 markdown 源码走（App 传进来的是 currentFile.dirty ?? content，
  // 即最近一次序列化的结果）。不直接读 editor.state.doc 是因为这里要的是
  // 「用户写的那份文本」，顺带让纯函数 extractOutline 有真实调用点。
  let entries = $derived(extractOutline(markdown));

  function jump(index: number) {
    const editor = activeEditor.editor;
    const entry = entries[index];
    if (!editor || !entry) return;

    const heads = headingJumpPositions(editor.state.doc);
    const at = heads[index];
    // 主路径是「第 index 个标题」（两边顺序一致）。对不上时——源码比文档旧
    // （防抖窗口里刚敲的标题）、或 setext 标题——按 level + 文字找第一个同名项。
    const head =
      at && at.level === entry.level && at.text === entry.text
        ? at
        : heads.find((h) => h.level === entry.level && h.text === entry.text);
    if (!head) return;

    const el = editor.view.nodeDOM(head.pos) as HTMLElement | null;
    // 不做平滑动画：大纲点击是「定位」不是「过渡」，跳完就该立刻在眼前；
    // 而且平滑滚动在无头浏览器里不会被驱动，探针验证不了（见证据文件）。
    el?.scrollIntoView({ block: "start" });
  }
</script>

<aside class="outline-panel" aria-label="文档大纲">
  <div class="outline-head">
    <span class="outline-title">大纲</span>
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
          <button
            class="outline-link"
            onclick={() => jump(i)}
            title={entry.text}
          >
            {entry.text}
          </button>
        </li>
      {/each}
    </ul>
  {/if}
</aside>

<style>
  .outline-panel {
    /* 固定宽度、不参与压缩：正文让出这 220px（.cathaya-content 是 flex） */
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
    padding: 0.5rem 0.5rem 0.5rem 0.75rem;
    color: var(--cathaya-faint);
    font-size: var(--cathaya-fs-11);
    letter-spacing: 0.04em;
  }

  .outline-title {
    flex: 1;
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

  /* 三档缩进：H1 顶格、H2/H3 各进 0.7rem，层级靠缩进和字号，不靠颜色 */
  .outline-item {
    margin: 0;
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

  /* 键盘焦点环和按压反馈不在这里写：global.css 的 :focus-visible /
     button:active 已经全站生效（输入框和编辑器除外），重复一遍只会
     在改主题时多出要同步的地方。 */

  .outline-empty {
    margin: 0;
    padding: 0 0.85rem;
    color: var(--cathaya-faint);
    font-size: var(--cathaya-fs-12);
  }
</style>