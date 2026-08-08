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

        // 标记 dirty + 触发自动保存
        // markDirty 内部会同步更新 tab 的 dirty 状态
        if (currentFile.path) {
          const wasDirty = currentFile.dirty !== null;
          markDirty(md);
          // 状态可能从 saved 变 dirty，需要触发自动保存
          if (!wasDirty && currentFile.dirty !== null) {
            triggerAutoSave();
          } else if (currentFile.dirty !== null) {
            // 还在编辑中，重置定时器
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
          // 打开文件：解析 markdown
          markdownToEditor(editor!, content);
          updateCharCount(content);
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

<div bind:this={element} class="cathaya-editor"></div>

<style>
  .cathaya-editor {
    height: 100%;
    width: 100%;
    padding: 2rem 4rem 4rem;
    overflow-y: auto;
  }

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
