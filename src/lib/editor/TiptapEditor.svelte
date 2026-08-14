<!--
  TiptapEditor.svelte
  P1 版：
  - 接 markdownToEditor / editorToMarkdown 双向同步
  - onUpdate 触发自动保存 + 字符统计
  - 内容变更通过 store 暴露给其他组件（App.svelte 拿字符数）
  - 监听 currentFile 变化 → 重载内容
-->
<script lang="ts">
  import { onMount, onDestroy, untrack } from "svelte";
  import { Editor } from "@tiptap/core";

  import { createExtensions } from "./extensions";
  import { editorToMarkdown, markdownToEditor } from "./markdown";
  import { autoHideScrollbar } from "../actions/scrollbarAutoHide";
  import {
    currentFile,
    triggerAutoSave,
    updateCharCount,
    markDirty,
  } from "../stores/cathaya.svelte";

  let element: HTMLElement;
  let editor: Editor | null = $state(null);
  let lastLoadedPath: string | null = null;
  let lastLoadedRevision = -1;
  let suppressUpdate = false; // 程序改内容时不触发自动保存

  onMount(() => {
    editor = new Editor({
      element,
      extensions: createExtensions(),
      content: "",
      autofocus: "end",
      onUpdate: ({ editor }) => {
        if (suppressUpdate) return;

        const md = editorToMarkdown(editor);
        updateCharCount(md);

        // 标记 dirty + 触发自动保存（重置防抖计时器）。
        // markDirty 内部会同步更新 tab 的 dirty 状态；
        // 内容回到磁盘版本时 markDirty 会把 dirty 置回 null，这里不用管。
        if (currentFile.path) {
          markDirty(md);
          if (currentFile.dirty !== null) {
            triggerAutoSave();
          }
        }
      },
    });
  });

  // 监听 currentFile 变化 → 重载内容
  $effect(() => {
    const path = currentFile.path;
    const content = currentFile.content;
    const revision = currentFile.revision;
    if (!editor) return;

    // 只有「换了文件」或「内容重新从磁盘来了」才重灌编辑器。
    // 保存成功后 content 会被赋成 dirty 的值，但 revision 不变，
    // 所以不会重灌——否则光标会被打回开头。
    if (path === lastLoadedPath && revision === lastLoadedRevision) return;

    untrack(() => {
      suppressUpdate = true;
      try {
        if (path) {
          // 打开文件：解析 markdown，光标移到开头，视图滚到顶部。
          // 不重置的话会继承上一个文件的滚动位置——上一个滚在中间，
          // 新文件打开也在中间，用户会以为内容丢了上半截。
          markdownToEditor(editor!, content, { cursor: "start" });
          updateCharCount(content);
          // 兜底：setContent 的 cursor 不一定重置滚动位置，显式滚到顶。
          // 滚动容器是外层 .cathaya-editor（element），不是 .ProseMirror。
          element.scrollTop = 0;
        } else {
          // 关文件：清空
          editor!.commands.setContent("", { emitUpdate: false });
          updateCharCount("");
        }
        lastLoadedPath = path;
        lastLoadedRevision = revision;
      } finally {
        suppressUpdate = false;
      }
    });
  });

  onDestroy(() => {
    editor?.destroy();
  });
</script>

<div bind:this={element} class="cathaya-editor scrollbar-auto-hide" use:autoHideScrollbar></div>

<style>
  .cathaya-editor {
    height: 100%;
    width: 100%;
    padding: 2rem 4rem 4rem;
    overflow-y: auto;
  }

  /* 滚动条自动隐藏的全局样式在 App.svelte 里 */

  :global(.cathaya-editor .ProseMirror) {
    min-height: 100%;
    max-width: 800px;
    margin: 0 auto;
  }

  /* 表格 */
  :global(.ProseMirror table) {
    border-collapse: collapse;
    margin: 0.8em 0;
    width: 100%;
  }

  :global(.ProseMirror th),
  :global(.ProseMirror td) {
    border: 1px solid var(--cathaya-border);
    padding: 0.4em 0.6em;
    text-align: left;
  }

  :global(.ProseMirror th) {
    background: var(--cathaya-border);
    font-weight: 600;
  }

  /* 高亮 */
  :global(.ProseMirror mark) {
    background: #fff3a3;
    color: inherit;
    padding: 0.05em 0.15em;
    border-radius: 2px;
  }

  @media (prefers-color-scheme: dark) {
    :global(.ProseMirror mark) {
      background: #5a4a00;
      color: #fff3a3;
    }
  }
</style>
