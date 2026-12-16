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
  import { getActiveTab, openFileInTab } from "../stores/tabs.svelte";
  import { resolveWikiTarget, backlinksOf, outlinksOf } from "../wiki/wikiStore.svelte";
  import { showToast } from "../stores/toast.svelte";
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
      // docPath 给图片节点用：相对路径要相对「当前文档所在目录」解析
      extensions: createExtensions({ largeDoc: large, docPath: () => currentFile.path }),
      content: "",
      // 草稿（新建）不抢焦点：焦点该落在标题行上，让用户先写标题。
      // 打开已有文件才把光标放到正文末尾。
      autofocus: currentFile.path ? "end" : false,
      editorProps: {
        // 点双链跳转。放在 handleClick 而不是容器 onclick：
        // 一是 ProseMirror 自己就知道点击落在哪个位置，二是避免
        // 给外层 div 挂 click 触发的 a11y 警告。
        handleClick(_view, _pos, event) {
          const el = (event.target as HTMLElement | null)?.closest?.(".wiki-link") as
            | HTMLElement
            | null;
          if (!el) return false;
          const target = el.dataset.wikiTarget?.trim();
          if (!target) return false;
          event.preventDefault();
          void handleWikiJump(target);
          return true; // 拦掉这次点击，别让光标跑进去
        },
      },
      onUpdate: () => {
        if (suppressUpdate) return;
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

  // ===== 文档标题行（2026-12-09 重做：变成可编辑的正文第一行）=====
  //
  // 以前标题是个 <button>，点一下才变成 <input>——作者的原话是
  // 「标题是标题，正文是正文」。现在它是 contenteditable 的 h1，
  // 光标直接点进去就能改，视觉上和正文连成一片（同一套字号/行高/左右边距）。
  //
  // 三种状态：
  //   · 草稿（还没落盘）：显示灰色日期占位，光标默认在这里
  //   · 已落盘、正文没有 H1：显示文件名，改了即重命名
  //   · 已落盘、正文自带 # 标题：不显示这一行（避免和正文 H1 重复）

  const isDraft = $derived(!currentFile.path);

  const showTitleRow = $derived.by(() => {
    if (isDraft) return true;
    const fallback = stripExtension(baseName(currentFile.path!));
    return resolveDocTitle(currentFile.content, fallback) !== null;
  });

  /** 标题的真实文本：草稿用用户敲的，已落盘用文件名 */
  const titleText = $derived(
    currentFile.path ? stripExtension(baseName(currentFile.path)) : currentFile.draftTitle,
  );

  /**
   * 草稿态把焦点明确放到标题行。
   *
   * 为什么必须显式做：编辑器 `autofocus: false`，标题行也没人 focus，
   * 焦点落空后浏览器会把它交给页面上第一个可编辑元素——恰好就是标题。
   * 用户点「新建」后直接打字，字就全进了标题。
   */
  $effect(() => {
    if (isDraft && titleEl) {
      queueMicrotask(() => {
        if (isDraft && titleEl && document.activeElement !== titleEl) {
          titleEl.focus();
        }
      });
    }
  });

  function todayLabel(): string {
    const d = new Date();
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    const dd = String(d.getDate()).padStart(2, "0");
    return `${d.getFullYear()}-${mm}-${dd}`;
  }

  const titlePlaceholder = $derived(isDraft ? todayLabel() : "");

  let titleEl = $state<HTMLElement | null>(null);
  let titleTimer: ReturnType<typeof setTimeout> | null = null;
  let titleError = $state<string | null>(null);
  let lastTitleKey = "";

  /**
   * 切换文件时把标题内容灌进 DOM。
   *
   * 刻意**不用** `>{titleText}</h1>` 绑定：那样每次 titleText 变都会重建
   * 文本节点，用户正在打字时光标会被弹到开头。只在「换文件」这个时机灌一次。
   */
  $effect(() => {
    const el = titleEl; // 读一下，元素从 null 变成实例时这个 effect 会重跑
    const key = currentFile.path ?? "__draft__";
    // 注意顺序：先确认元素在，再记 lastTitleKey。
    // 反过来的话，第一轮（元素还没挂载）就把 key 记下了，
    // 元素挂载时会被「key 没变」挡在门外，focus 永远不执行。
    if (!el) return;
    if (key === lastTitleKey) return;
    lastTitleKey = key;
    el.innerText = titleText;
    // 新建草稿：光标直接落在标题上，符合「新建后先写标题」的直觉。
    // 用 rAF 而不是微任务——微任务跑的时候元素可能还没完成布局，focus 会静默失败。
    if (key === "__draft__") {
      requestAnimationFrame(() => el.focus());
    }
  });

  function onTitleInput() {
    if (!titleEl) return;
    const text = titleEl.innerText.replace(/\n+/g, " ").trim();
    titleError = null;
    if (!currentFile.path) {
      // 草稿：先记进 store，落盘时拿它当文件名；标签标题也跟着变
      currentFile.draftTitle = text;
      const tab = getActiveTab();
      if (tab) tab.title = text || "未命名";
      // 只写了标题也算「开始写了」——同样要落盘。
      // 之前只在正文有内容时才落盘，用户写完标题就切走 → 标题丢了。
      if (text) {
        markDirtyTick();
        triggerAutoSave();
      }
    }
    if (titleTimer) clearTimeout(titleTimer);
    titleTimer = setTimeout(() => void commitTitle(), 700);
  }

  function onTitlePaste(e: ClipboardEvent) {
    // 标题只能是一行纯文本：粘贴带格式的内容会把 h1 弄成一堆 span
    e.preventDefault();
    const text = (e.clipboardData?.getData("text/plain") ?? "").replace(/\n+/g, " ");
    document.execCommand("insertText", false, text);
  }

  function onTitleKeydown(e: KeyboardEvent) {
    e.stopPropagation(); // 别让 ⌘W / ⌘T 之类在标题里穿透
    if (e.key === "Enter") {
      // Enter 不换行，直接跳进正文第一行（Notion 的行为）
      e.preventDefault();
      void commitTitle();
      editor?.commands.focus("start");
    } else if (e.key === "Escape") {
      e.preventDefault();
      if (titleEl) titleEl.innerText = titleText;
      titleEl?.blur();
    }
  }

  async function commitTitle() {
    if (titleTimer) {
      clearTimeout(titleTimer);
      titleTimer = null;
    }
    const text = (titleEl?.innerText ?? "").replace(/\n+/g, " ").trim();
    if (!currentFile.path) {
      currentFile.draftTitle = text;
      return;
    }
    const path = currentFile.path;
    const oldStem = stripExtension(baseName(path));
    if (!text || text === oldStem) return;
    const newPath = composeRenamePath(path, text);
    if (!newPath) {
      titleError = "标题里不能有 / 或 :";
      if (titleEl) titleEl.innerText = oldStem;
      return;
    }
    // 改名前先把未保存内容落盘：改名后 tab.path 指向新路径，
    // initFileSync 会从磁盘重新加载——不先存的话防抖窗口里的几键会丢。
    await saveFile();
    // doRename 的第二个参数是**文件名**（内部自己拼父目录），传完整路径会重复拼接
    const newBase = newPath.slice(newPath.lastIndexOf("/") + 1);
    await doRename(path, newBase);
  }

  /**
   * 点双链跳转。
   *
   * 用事件委托而不是给每个 decoration 绑监听——decoration 每次文档变化都会重建，
   * 绑在上面的监听会跟着泄漏。挂在容器上一次就够。
   */
  /** 引用了当前文档的那些文件（靠 wiki 索引算） */
  const backlinks = $derived(
    currentFile.path ? backlinksOf(currentFile.path) : [],
  );
  /** 当前文档链出去的那些 */
  const outlinks = $derived(currentFile.path ? outlinksOf(currentFile.path) : []);

  async function handleWikiJump(target: string) {
    const path = resolveWikiTarget(target);
    if (path) {
      await openFileInTab(path);
    } else {
      showToast(`「${target}」还没创建`);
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
  class="cathaya-editor scrollbar-auto-hide"
  class:has-doc-title={showTitleRow}
  class:large-doc={editorLargeDoc}
  use:autoHideScrollbar
  style={editorStyle}
>
  {#if showTitleRow}
    <div class="doc-title-slot">
      <h1
        class="doc-title"
        contenteditable="true"
        aria-label="文档标题"
        spellcheck="false"
        data-placeholder={titlePlaceholder}
        bind:this={titleEl}
        oninput={onTitleInput}
        onkeydown={onTitleKeydown}
        onpaste={onTitlePaste}
        onblur={() => void commitTitle()}
      ></h1>
      {#if titleError}
        <div class="doc-title-error" role="alert">{titleError}</div>
      {/if}
    </div>
  {/if}

  <!-- Tiptap 的挂载点单独一层：这样反向链接区天然排在正文之后，
       不用靠 flex order 去猜顺序（Tiptap 会往挂载点里 append 编辑器 DOM）。 -->
  <div class="editor-mount" bind:this={element}></div>

  {#if currentFile.path && (backlinks.length > 0 || outlinks.length > 0)}
    <div class="wiki-panel">
      {#if backlinks.length > 0}
        <div class="wiki-group">
          <div class="wiki-group-title">
            {backlinks.length} 个文件提到了本文
          </div>
          <div class="wiki-chips">
            {#each backlinks as b (b.path)}
              <button class="wiki-chip" onclick={() => void openFileInTab(b.path)}>
                {b.name}
              </button>
            {/each}
          </div>
        </div>
      {/if}
      {#if outlinks.length > 0}
        <div class="wiki-group">
          <div class="wiki-group-title">本文提到了</div>
          <div class="wiki-chips">
            {#each outlinks as o (o.path)}
              <button class="wiki-chip" onclick={() => void openFileInTab(o.path)}>
                {o.name}
              </button>
            {/each}
          </div>
        </div>
      {/if}
    </div>
  {/if}
</div>

<style>
  .editor-mount {
    /* 让正文把剩余高度撑满，短文档时反向链接区不会跑到屏幕中间 */
    flex: 1 0 auto;
  }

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

  /* 大文档：让浏览器跳过屏幕外块的布局与绘制。
     content-visibility: auto 是唯一一个「不改变文档结构、不打断编辑」的
     虚拟化手段——ProseMirror 自己不做虚拟滚动，而自己实现会跟选区、
     撤销栈、输入法打架。
     contain-intrinsic-size 给一个估算高度，否则未渲染的块高度算 0，
     滚动条会在滚动过程中不停跳动。 */
  :global(.cathaya-editor.large-doc .ProseMirror > *) {
    content-visibility: auto;
    contain-intrinsic-size: auto 6em;
  }

  /* 有默认标题行时给正文让出标题的高度，短文档不再多出一条滚动量 */
  :global(.cathaya-editor.has-doc-title .ProseMirror) {
    min-height: calc(100% - 3rem);
  }

  /* 文档标题行：和正文的 h1 用同一套排版，看起来就是正文的第一行。
     它不在 ProseMirror 里（是 contenteditable 的 h1），所以字号/行高/
     字间距必须和 global.css 的 .ProseMirror h1 手动对齐，改一处要改两处。 */
  .doc-title-slot {
    max-width: var(--editor-width, 720px);
    margin: 0 auto;
  }

  .doc-title {
    display: block;
    width: 100%;
    font-size: 1.875em;
    font-weight: 700;
    line-height: 1.2;
    letter-spacing: -0.02em;
    /* 下边距 0.35em：和正文的 padding-top 3px 叠起来约 10px，
       既不像两块东西，也不至于贴在一起 */
    margin: 0 0 0.35em;
    padding: 0;
    color: var(--cathaya-fg);
    background: none;
    border: none;
    outline: none;
    font-family: inherit;
    cursor: text;
    word-break: break-word;
    white-space: pre-wrap;
  }

  /* 空标题显示灰色日期占位（草稿状态）。contenteditable 空元素没有子节点，
     :empty 成立，::before 能画出来。用户一敲字占位就消失。 */
  .doc-title:empty::before {
    content: attr(data-placeholder);
    color: var(--cathaya-faint);
    pointer-events: none;
  }

  .doc-title-error {
    margin-top: 0.3rem;
    font-size: var(--cathaya-fs-12);
    color: var(--cathaya-danger);
  }

  /* 双链：像链接但更轻——下面一条淡虚线，悬停才显色。
     不使用蓝色，是为了不和普通外链抢注意力。 */
  :global(.ProseMirror .wiki-link) {
    color: var(--cathaya-wiki, #6b7fd7);
    border-bottom: 1px dashed color-mix(in srgb, var(--cathaya-wiki, #6b7fd7) 45%, transparent);
    cursor: pointer;
    transition: background-color var(--cathaya-motion-fast) ease;
    border-radius: 2px;
  }

  :global(.ProseMirror .wiki-link:hover) {
    background: color-mix(in srgb, var(--cathaya-wiki, #6b7fd7) 10%, transparent);
  }

  /* 目标文件还不存在：只给个淡淡的虚线下划线，不喊「错误」 */
  :global(.ProseMirror .wiki-link-broken) {
    color: var(--cathaya-faint);
    border-bottom-style: dotted;
  }

  /* 反向链接 / 出链区：正文末尾一块安静的分区，和正文同栏宽。
     没有就完全不出现——不要给「0 个引用」的位置。 */
  .wiki-panel {
    max-width: var(--editor-width, 720px);
    margin: 2.5rem auto 0;
    padding-top: 1.25rem;
    border-top: 1px solid var(--cathaya-border);
    display: flex;
    flex-direction: column;
    gap: 1.1rem;
  }

  .wiki-group-title {
    font-size: var(--cathaya-fs-12);
    color: var(--cathaya-faint);
    margin-bottom: 0.45rem;
    user-select: none;
  }

  .wiki-chips {
    display: flex;
    flex-wrap: wrap;
    gap: 0.4rem;
  }

  .wiki-chip {
    font-size: var(--cathaya-fs-13);
    font-family: inherit;
    padding: 0.2rem 0.6rem;
    border-radius: var(--cathaya-radius-tight, 8px);
    background: var(--cathaya-hover);
    color: var(--cathaya-fg);
    border: none;
    cursor: pointer;
    transition: background-color var(--cathaya-motion-fast) ease;
  }

  .wiki-chip:hover {
    background: color-mix(in srgb, var(--cathaya-fg) 10%, var(--cathaya-hover));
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
