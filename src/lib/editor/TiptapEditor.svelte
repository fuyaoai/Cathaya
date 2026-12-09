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
  import { setActiveEditor } from "./activeEditor.svelte";
  import {
    currentFile,
    saveFile,
    triggerAutoSave,
    updateCharCount,
    markDirtyTick,
    commitSerialized,
    registerSerializeFlusher,
    LARGE_DOC_THRESHOLD,
  } from "../stores/cathaya.svelte";
  import { settings, FONT_SCALE_BODY } from "../stores/settings.svelte";
  import { baseName } from "../stores/sidebar.svelte";
  import { resolveDocTitle, stripExtension, composeRenamePath } from "./docTitle";
  import { doRename } from "../sidebar/fileops";

  /** 序列化防抖：停止输入 300ms 才做一次全量序列化（PRD §8.1 隐患 2） */
  const SERIALIZE_DELAY = 300;

  /** 衬线正文的字体栈：macOS 自带宋体优先，西文走 New York/Georgia */
  const SERIF_STACK =
    '"New York", "Songti SC", "Noto Serif SC", "STSong", Georgia, "Times New Roman", serif';

  let element: HTMLElement;
  let editor: Editor | null = $state(null);
  let lastLoadedPath: string | null = null;
  let lastLoadedRevision = -1;
  let suppressUpdate = false; // 程序改内容时不触发自动保存
  let serializeTimer: ReturnType<typeof setTimeout> | null = null;

  // 大文档模式（PRD §8.1）：超过阈值重建为精简扩展（关语法高亮 + Typography）
  let largeDoc = $derived(
    currentFile.path !== null && currentFile.content.length > LARGE_DOC_THRESHOLD,
  );
  // 当前编辑器实例用的扩展配置，避免重复重建
  let editorLargeDoc = $state(false);

  /** 防抖全量序列化：更新 currentFile.dirty + 字符数（不触发保存） */
  function scheduleSerialize() {
    if (serializeTimer) clearTimeout(serializeTimer);
    serializeTimer = setTimeout(() => {
      serializeTimer = null;
      if (!editor || suppressUpdate) return;
      commitSerialized(editorToMarkdown(editor));
    }, SERIALIZE_DELAY);
  }

  function createEditor(large: boolean): Editor {
    return new Editor({
      element,
      extensions: createExtensions({ largeDoc: large }),
      content: "",
      autofocus: "end",
      onUpdate: () => {
        if (suppressUpdate) return;
        if (!currentFile.path) return;
        // 每键只做 O(1) 置脏 + 重置两个防抖定时器（序列化 300ms / 保存 1.5s）。
        // 不再每次 keystroke 全量序列化——大文档掉帧的根源（PRD 隐患 2）。
        markDirtyTick();
        scheduleSerialize();
        triggerAutoSave();
      },
    });
  }

  // 编辑器的字体/字号/行宽设置（设置面板「编辑器」组）通过 CSS 变量下发，
  // 样式规则里 var() 取用；改设置只换变量值，不重建编辑器。
  //
  // 字号来自全局档位（小 14 / 中 16 / 大 18），不再是一个自由数值——
  // 作者 2026-12-08 定：要的是「整体看东西舒不舒服」，不是逐 px 调参。
  let editorStyle = $derived(
    `--editor-font: ${settings.editorFont === "serif" ? SERIF_STACK : "inherit"}; ` +
      `--editor-size: ${FONT_SCALE_BODY[settings.fontScale]}px; ` +
      `--editor-width: ${settings.editorLineWidth}px;`,
  );

  // 文档内默认标题行（2026-11-02 作者要求）：正文不以 H1 开头时，
  // 内容区第一行显示文档标题（front matter 的 title 字段 → 文件名去扩展名）。
  // 正文自带 # 标题时不显示，避免重复。点击可改名（改的是文件名，纯展示不写入正文）。
  const docTitle = $derived.by(() => {
    if (!currentFile.path) return null; // 空白标签不显示
    const fallback = stripExtension(baseName(currentFile.path));
    return resolveDocTitle(currentFile.content, fallback);
  });

  // ===== 标题行点击改名 =====
  let titleRenaming = $state(false);
  let titleDraft = $state("");
  let titleError = $state<string | null>(null);
  let titleInputEl = $state<HTMLInputElement | null>(null);
  // Enter 提交后输入框卸载会补发一次 blur，用它保证只走一次
  let titleSettled = false;

  function startTitleRename() {
    if (!currentFile.path) return;
    titleDraft = stripExtension(baseName(currentFile.path));
    titleError = null;
    titleSettled = false;
    titleRenaming = true;
  }

  function cancelTitleRename() {
    titleSettled = true;
    titleRenaming = false;
    titleError = null;
  }

  async function commitTitleRename() {
    if (titleSettled || !titleRenaming) return;
    const path = currentFile.path;
    if (!path) {
      cancelTitleRename();
      return;
    }
    const base = baseName(path);
    const oldStem = stripExtension(base);
    const v = titleDraft.trim();
    if (!v || v === oldStem) {
      cancelTitleRename();
      return; // 空 / 没改 → 取消
    }
    const newPath = composeRenamePath(path, v);
    if (!newPath) {
      titleError = "标题里不能有 / 或 :";
      return; // 就地改错，不退出编辑
    }
    titleSettled = true;
    titleRenaming = false;
    // 改名前先把未保存内容落盘：改名后 tab.path 指向新路径，
    // initFileSync 会从磁盘重新加载——不先存的话防抖窗口里的几键会丢。
    await saveFile();
    // doRename 的第二个参数是**文件名**（内部会自己拼父目录），传完整路径会重复拼接
    const newBase = newPath.slice(newPath.lastIndexOf("/") + 1);
    await doRename(path, newBase);
    // tab.path 已被 doRename→renameTabTitle 更新，initFileSync 会自动
    // 重新加载（内容相同）并把文件监听挪到新路径，这里无需再动 currentFile。
  }

  // 输入框挂载后自动聚焦并全选（改名从「选中整个标题」开始，和访达一致）
  $effect(() => {
    if (titleRenaming && titleInputEl) {
      titleInputEl.focus();
      titleInputEl.select();
    }
  });

  function titleKeydown(e: KeyboardEvent) {
    // 别让 ⌘W / ⌘T 之类的全局快捷键在改名输入时穿透
    e.stopPropagation();
    if (e.key === "Enter") {
      e.preventDefault();
      void commitTitleRename();
    } else if (e.key === "Escape") {
      e.preventDefault();
      cancelTitleRename();
    }
  }

  onMount(() => {
    editor = createEditor(largeDoc);
    editorLargeDoc = largeDoc;
    // 让编辑器外面的组件（页面内搜索条）能拿到实例
    setActiveEditor(editor);
    // 编辑器刚建出来是空的，强制下面的 $effect 重灌一次
    lastLoadedPath = null;
    lastLoadedRevision = -1;
    // 把「强制序列化」能力交给 cathaya store：保存 / 关窗落盘前调用，
    // 保证写盘的是编辑器最新内容（防抖窗口里的几键不丢）。
    registerSerializeFlusher(() => {
      if (!editor) return currentFile.dirty;
      const md = editorToMarkdown(editor);
      commitSerialized(md);
      return currentFile.dirty;
    });
  });

  // 大文档状态变化（换文件导致超阈值/掉出阈值）→ 重建编辑器换扩展集。
  // 重建只发生在打开/切换文件时，编辑过程中 largeDoc 不变，不会闪。
  $effect(() => {
    if (!editor) return;
    const target = largeDoc;
    if (target === editorLargeDoc) return;
    editorLargeDoc = target;

    const content = currentFile.content;
    editor.destroy();
    editor = createEditor(target);
    setActiveEditor(editor);
    // 重灌当前内容（setContent 带 emitUpdate:false，不触发 onUpdate）
    suppressUpdate = true;
    try {
      markdownToEditor(editor, content, { cursor: "start" });
      element.scrollTop = 0;
      lastLoadedPath = currentFile.path;
      lastLoadedRevision = currentFile.revision;
    } finally {
      suppressUpdate = false;
    }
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
      // 切文件时清掉还没落地的防抖序列化：旧定时器醒来会用**新**文件
      // 的编辑器内容覆盖 dirty，把脏数据记到错误路径上。
      if (serializeTimer) {
        clearTimeout(serializeTimer);
        serializeTimer = null;
      }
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
          // 切文件的轻淡入：内容硬切观感生硬，150ms 的透明度爬升
          // 让新文档「落」进视口（不挡输入，纯视觉）。
          element.animate?.(
            [{ opacity: 0.45 }, { opacity: 1 }],
            { duration: 150, easing: "ease-out" },
          );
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
    if (serializeTimer) clearTimeout(serializeTimer);
    setActiveEditor(null);
    editor?.destroy();
  });
</script>

<div
  bind:this={element}
  class="cathaya-editor scrollbar-auto-hide"
  class:has-doc-title={!!docTitle}
  use:autoHideScrollbar
  style={editorStyle}
>
  {#if docTitle}
    <div class="doc-title-slot">
      {#if titleRenaming}
        <div class="doc-title-edit">
          <input
            bind:this={titleInputEl}
            bind:value={titleDraft}
            class="doc-title-input"
            class:invalid={!!titleError}
            aria-label="文档标题"
            spellcheck="false"
            autocomplete="off"
            onkeydown={titleKeydown}
            oninput={() => (titleError = null)}
            onblur={() => void commitTitleRename()}
          />
          {#if titleError}
            <div class="doc-title-error" role="alert">{titleError}</div>
          {/if}
        </div>
      {:else}
        <button
          class="doc-title"
          title="点击修改标题"
          onclick={startTitleRename}
        >{docTitle}</button>
      {/if}
    </div>
  {/if}
</div>

<style>
  .cathaya-editor {
    height: 100%;
    width: 100%;
    padding: 2rem 4rem 4rem;
    overflow-y: auto;
    /* 字体/字号设置走变量；默认值兜回全局基准 */
    font-family: var(--editor-font, inherit);
    font-size: var(--editor-size, inherit);
  }

  /* 滚动条自动隐藏的样式在 global.css（.scrollbar-auto-hide） */

  :global(.cathaya-editor .ProseMirror) {
    min-height: 100%;
    max-width: var(--editor-width, 720px);
    margin: 0 auto;
  }

  /* 有默认标题行时给正文让出标题的高度，短文档不再多出一条滚动量 */
  :global(.cathaya-editor.has-doc-title .ProseMirror) {
    min-height: calc(100% - 3rem);
  }

  /* 文档内默认标题行：与 ProseMirror h1 同排版（2em/700/-0.02em），
   * 和正文同一栏宽居中；点击把光标送到正文开头。 */
  .doc-title-slot {
    max-width: var(--editor-width, 720px);
    margin: 0 auto;
  }

  .doc-title {
    display: block;
    width: 100%;
    text-align: left;
    font-size: 2em;
    font-weight: 700;
    line-height: 1.25;
    letter-spacing: -0.02em;
    margin: 0 0 0.45em;
    padding: 0;
    color: var(--cathaya-fg);
    background: none;
    border: none;
    border-radius: 6px;
    font-family: inherit;
    cursor: text;
    transition: background-color var(--cathaya-motion-fast) ease;
  }

  /* hover 给一层极轻底色，暗示可点（点击进入改名） */
  .doc-title:hover {
    background: var(--cathaya-hover);
  }

  .doc-title-input {
    display: block;
    width: 100%;
    font-size: 2em;
    font-weight: 700;
    line-height: 1.25;
    letter-spacing: -0.02em;
    color: var(--cathaya-fg);
    background: var(--cathaya-bg);
    border: 1px solid var(--cathaya-accent);
    border-radius: 6px;
    padding: 0 0.25em;
    outline: none;
    font-family: inherit;
  }

  .doc-title-input.invalid {
    border-color: var(--cathaya-danger);
  }

  .doc-title-error {
    margin-top: 0.3rem;
    font-size: var(--cathaya-fs-12);
    color: var(--cathaya-danger);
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
    padding: 0.45em 0.65em;
    text-align: left;
  }

  :global(.ProseMirror th) {
    background: var(--cathaya-border);
    font-weight: 600;
  }

  /* 表格斑马纹：列多的时候隔行能对得上 */
  :global(.ProseMirror tbody tr:nth-child(even)) {
    background: rgba(127, 127, 127, 0.06);
  }

  /* 图片：撑爆行宽是最常见的排版事故，圆角和阅读区的圆角语言一致 */
  :global(.ProseMirror img) {
    max-width: 100%;
    height: auto;
    border-radius: 6px;
    margin: 0.6em 0;
  }

  /* 高亮。颜色走 --cathaya-warn-*，暗色由 <html data-theme> 切换，
     所以这里不需要 @media (prefers-color-scheme) —— 那个会无视用户
     在侧边栏底栏手选的亮/暗模式。 */
  :global(.ProseMirror mark) {
    background: var(--cathaya-warn-bg);
    color: var(--cathaya-warn-fg);
    padding: 0.05em 0.15em;
    border-radius: 2px;
  }
</style>
