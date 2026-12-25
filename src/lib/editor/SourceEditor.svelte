<!--
  SourceEditor.svelte
  源码模式（PRD §3.1.2）：一个纯文本 textarea，直接编辑 markdown 原文。

  和 TiptapEditor 的关键区别：**不序列化**。textarea 的 value 就是 .md 原文，
  保存时原样写盘——所以源码模式能救「大文档 / 编辑器序列化把内容改坏」这类
  兜底场景（PRD §8.1：超 2MB 建议用源码模式打开）。

  接入现有保存链的方式：
    · 每次 input → markDirtyTick（O(1) 置脏）+ commitSerialized（更新快照/字数）
      + triggerAutoSave（1.5s 防抖落盘），和 Tiptap 的 onUpdate 完全同一条路。
    · 注册 serializeFlusher → saveFile / 导出前拿到 textarea 的最新值，
      防抖窗口里的几键不丢。
    · 外部修改检测走 currentFile.revision：本地不脏时后端会把磁盘内容灌进来，
      这里的 $effect 跟着重灌；本地脏时后端只弹提示条、不动 currentFile，
      用户输入不会被覆盖（沿用 saveConflict 语义）。
-->

<script lang="ts">
  import { onMount, onDestroy } from "svelte";

  import {
    currentFile,
    markDirtyTick,
    commitSerialized,
    triggerAutoSave,
    updateCharCount,
    registerSerializeFlusher,
    clearSerializeFlusher,
  } from "../stores/cathaya.svelte";
  import { settings, FONT_SCALE_BODY } from "../stores/settings.svelte";

  let el = $state<HTMLTextAreaElement | null>(null);
  let lastPath: string | null = null;
  let lastRevision = -1;

  // 字号/行宽走和 TiptapEditor 同一套 CSS 变量，设置面板改了立刻生效。
  // 源码模式刻意用等宽字体（不看 editorFont 的衬线/无衬线设置）。
  let editorStyle = $derived(
    `--editor-size: ${FONT_SCALE_BODY[settings.fontScale]}px; ` +
      `--editor-width: ${settings.editorLineWidth}px;`,
  );

  /** 保存/导出前取源码：textarea 的 value 就是 markdown 原文，不二次序列化 */
  function serializeNow(): string | null {
    return el ? el.value : currentFile.dirty;
  }

  function onInput() {
    if (!el) return;
    markDirtyTick();
    commitSerialized(el.value);
    triggerAutoSave();
  }

  // 换文件 / 磁盘重载（revision 变）→ 把源码灌进 textarea。
  // 只在 path 或 revision 变时重灌，编辑过程中 currentFile.content 不变，
  // 不会在打字时把光标弹走。
  $effect(() => {
    const path = currentFile.path;
    const revision = currentFile.revision;
    const content = currentFile.content;
    if (!el) return;
    if (path === lastPath && revision === lastRevision) return;
    lastPath = path;
    lastRevision = revision;
    el.value = content;
    el.scrollTop = 0;
    updateCharCount(content);
  });

  onMount(() => {
    registerSerializeFlusher(serializeNow);
    el?.focus();
  });

  onDestroy(() => {
    clearSerializeFlusher(serializeNow);
  });
</script>

<textarea
  class="source-editor scrollbar-auto-hide"
  style={editorStyle}
  bind:this={el}
  oninput={onInput}
  spellcheck="false"
  aria-label="Markdown 源码"
></textarea>

<style>
  .source-editor {
    display: block;
    box-sizing: border-box;
    width: 100%;
    /* 和 .ProseMirror 一样的内容宽度：max-width = 行宽 + 左右各 4rem padding */
    max-width: calc(var(--editor-width, 720px) + 8rem);
    height: 100%;
    margin: 0 auto;
    padding: 2rem 4rem 4rem;
    border: none;
    outline: none;
    resize: none;
    background: transparent;
    color: var(--cathaya-fg);
    caret-color: var(--cathaya-fg);
    font-family: ui-monospace, "SF Mono", "JetBrains Mono", Menlo, Consolas, monospace;
    font-size: var(--editor-size, 16px);
    line-height: 1.6;
    overflow-y: auto;
    white-space: pre-wrap;
    word-break: break-word;
  }
</style>