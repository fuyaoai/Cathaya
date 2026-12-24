<!--
  SettingsPanel.svelte
  设置面板。⌘, 唤起（macOS 的通用约定），Esc 关闭。

  为什么是遮罩层而不是独立窗口：
    多窗口在 v0.1 是占位状态（PRD 决策 D2），现在开不出第二个窗口。
    遮罩层还能和 ⌘P / ⌘⇧P 共用一套观感，不多引入一种"这是个什么东西"。

  这里每一项开关都带一句「为什么有这个开关」的说明。
  原因是这些开关本身是**临时的**——它们存在是为了让作者用一段时间再决定
  要不要把某个功能删掉。说明写清楚，几周后回来看才知道当初在犹豫什么。
-->
<script lang="ts">
  import { open } from "@tauri-apps/plugin-dialog";
  import OverlayShell from "../ui/OverlayShell.svelte";
  import { fly, fade } from "svelte/transition";
  import {
    settings,
    setSetting,
    resetSettings,
    type Settings,
  } from "../stores/settings.svelte";

  let { visible, onClose }: { visible: boolean; onClose: () => void } = $props();

  type Row = {
    /** 只列布尔开关；非布尔的设置（默认存储位置）单独渲染 */
    key: {
      [K in keyof Settings]: Settings[K] extends boolean ? K : never;
    }[keyof Settings];
    label: string;
    desc: string;
    /** 关掉之后是什么效果，用大白话写 */
    offHint: string;
  };

  const groups: { title: string; rows: Row[] }[] = [
    {
      title: "外观",
      rows: [
        {
          key: "showBrand",
          label: "顶栏显示 Cathaya 标志",
          desc: "左上角的 🌲 标志。",
          offHint: "关掉后顶栏只剩窗口按钮和右侧工具按钮，更沉浸。",
        },
        {
          key: "showFilePath",
          label: "顶栏显示文件名和路径",
          desc: "当前文件的文件名 + 所在目录。",
          offHint: "关掉后顶栏会变矮。文件名在标签栏和侧边栏里仍然看得到。",
        },
      ],
    },
    {
      title: "打开方式",
      rows: [
        {
          key: "useTabs",
          label: "使用多标签页",
          desc: "一个窗口里同时开多个文件，顶部有标签栏。",
          offHint:
            "关掉后一次只显示一个文件，点开新文件会就地换掉当前的（换之前自动保存）。⌘T / ⌘1-9 会失效。",
        },
        {
          key: "followSymlinks",
          label: "跟随符号链接",
          desc: "链接目录展开后显示目标文件夹的真实内容（PRD §3.1.3-A ⑤，立项理由）。",
          offHint:
            "关掉后符号链接目录不展开，树里只显示链接本身（名字后带 🔗 标记）。",
        },
        {
          key: "allowHtmlScripts",
          label: "允许 HTML 文件运行脚本",
          desc: "动态网页 / 可点击交互（折叠、图表、按钮）能正常工作。",
          offHint:
            "关掉后 HTML 只静态显示，所有脚本不执行（最安全）。打开不受信任的 HTML 时建议关闭。",
        },
      ],
    },
  ];

  // ===== 默认存储位置 =====
  //
  // 「新建」（顶栏 ＋ 图标 / ⌘N）会直接在这个文件夹里建「未命名.md」并打开，
  // 一个对话框都不弹。没设过的话，第一次点新建会让选一次，然后自动记在这里。
  async function pickDefaultSaveDir() {
    const picked = await open({
      directory: true,
      multiple: false,
      title: "选择新建文件的默认存储位置",
    });
    if (typeof picked === "string") setSetting("defaultSaveDir", picked);
  }

  type EditorFont = "system" | "serif";
  const fontOptions: { label: string; value: EditorFont }[] = [
    { label: "系统", value: "system" },
    { label: "衬线", value: "serif" },
  ];
  // 字号是**全局档位**（作者 2026-12-08 定）：影响整个界面，不只正文。
  // 中号正文 16px，小 14 / 大 18，界面字号同步 12 / 13 / 14。
  const fontScaleOptions: { label: string; value: Settings["fontScale"]; hint: string }[] = [
    { label: "小", value: "small", hint: "正文 14" },
    { label: "中", value: "medium", hint: "正文 16" },
    { label: "大", value: "large", hint: "正文 18" },
  ];
  const lineWidthOptions: { label: string; value: number }[] = [
    { label: "窄 600", value: 600 },
    { label: "中 720", value: 720 },
    { label: "宽 900", value: 900 },
  ];

  function handleKeydown(e: KeyboardEvent) {
    // 别让 ⌘W / ⌘T 之类的全局快捷键在面板开着时穿透过去
    e.stopPropagation();
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    }
  }
</script>

<OverlayShell
  open={visible}
  onClose={onClose}
  onkeydown={handleKeydown}
  ariaLabel="设置"
  width={560}
  maxHeight="76vh"
>
  <header class="settings-head">
    <span class="title">设置</span>
    <span class="hint">Esc</span>
  </header>

      <div class="settings-body">
        <p class="preamble">
          这几个开关是<strong>临时的</strong>——先用一段时间，想清楚了再决定把哪边写死。
        </p>

        {#each groups as g (g.title)}
          <section class="group">
            <h3 class="group-title">{g.title}</h3>
            {#each g.rows as row (row.key)}
              <label class="row">
                <input
                  type="checkbox"
                  checked={settings[row.key]}
                  onchange={(e) =>
                    setSetting(row.key, e.currentTarget.checked)}
                />
                <span class="row-text">
                  <span class="row-label">{row.label}</span>
                  <span class="row-desc">{row.desc}</span>
                  <span class="row-off">{row.offHint}</span>
                </span>
              </label>
            {/each}
          </section>
        {/each}

        <!-- 非布尔设置：单独一段，不进上面那个 groups 循环 -->
        <section class="group">
          <h3 class="group-title">编辑器</h3>
          <div class="seg-row">
            <div class="row-text">
              <span class="row-label">正文字体</span>
              <span class="row-desc">衬线适合长文阅读，系统字体和 macOS 界面一致。</span>
            </div>
            <div class="seg" role="group" aria-label="正文字体">
              {#each fontOptions as o (o.value)}
                <button
                  class="seg-cell"
                  class:active={settings.editorFont === o.value}
                  aria-pressed={settings.editorFont === o.value}
                  onclick={() => setSetting("editorFont", o.value)}
                >
                  {o.label}
                </button>
              {/each}
            </div>
          </div>
          <div class="seg-row">
            <div class="row-text">
              <span class="row-label">字体大小</span>
              <span class="row-desc">影响整个界面，不只正文。中号即正文 16px。⌘+ / ⌘- 快速调整，⌘0 还原。</span>
            </div>
            <div class="seg" role="group" aria-label="字体大小">
              {#each fontScaleOptions as o (o.value)}
                <button
                  class="seg-cell"
                  class:active={settings.fontScale === o.value}
                  aria-pressed={settings.fontScale === o.value}
                  title={o.hint}
                  onclick={() => setSetting("fontScale", o.value)}
                >
                  {o.label}
                </button>
              {/each}
            </div>
          </div>
          <div class="seg-row">
            <div class="row-text">
              <span class="row-label">正文行宽</span>
              <span class="row-desc">一行的最大宽度。默认 720px（和 Notion 一致）。看表格和代码可以调宽。</span>
            </div>
            <div class="seg" role="group" aria-label="正文行宽">
              {#each lineWidthOptions as o (o.value)}
                <button
                  class="seg-cell"
                  class:active={settings.editorLineWidth === o.value}
                  aria-pressed={settings.editorLineWidth === o.value}
                  onclick={() => setSetting("editorLineWidth", o.value)}
                >
                  {o.label}
                </button>
              {/each}
            </div>
          </div>
        </section>

        <section class="group">
          <h3 class="group-title">新建文件</h3>
          <div class="path-row">
            <div class="row-text">
              <span class="row-label">默认存储位置</span>
              <span class="row-desc">
                点顶栏的 ＋（或 ⌘N）新建时，文件直接存到这个文件夹，不弹对话框。
              </span>
              <span class="row-path" class:unset={!settings.defaultSaveDir}>
                {settings.defaultSaveDir ?? "还没设置（第一次新建时会让你选一次）"}
              </span>
            </div>
            <div class="path-actions">
              <button class="reset-btn" onclick={pickDefaultSaveDir}>
                选择文件夹…
              </button>
              {#if settings.defaultSaveDir}
                <button
                  class="reset-btn"
                  onclick={() => setSetting("defaultSaveDir", null)}
                >
                  清除
                </button>
              {/if}
            </div>
          </div>
        </section>
      </div>

      <footer class="settings-foot">
        <button class="reset-btn" onclick={resetSettings}>恢复默认</button>
        <span class="foot-note">改动立即生效并自动保存</span>
      </footer>
</OverlayShell>

<style>
  .settings-head {
    flex-shrink: 0;
    display: flex;
    align-items: center;
    padding: 0.7rem 1rem;
    border-bottom: 1px solid var(--cathaya-border);
  }

  .title {
    flex: 1;
    font-weight: 600;
    font-size: var(--cathaya-fs-15);
    color: var(--cathaya-fg);
  }

  .hint {
    font-family: "SF Mono", Menlo, monospace;
    font-size: var(--cathaya-fs-11);
    color: var(--cathaya-muted);
    border: 1px solid var(--cathaya-border);
    border-radius: 3px;
    padding: 0.05rem 0.3rem;
  }

  .settings-body {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: 0.9rem 1rem 1.1rem;
  }

  .preamble {
    margin: 0 0 1rem;
    font-size: var(--cathaya-fs-13);
    color: var(--cathaya-muted);
    line-height: 1.5;
  }

  .group + .group {
    margin-top: 1.3rem;
  }

  .group-title {
    margin: 0 0 0.5rem;
    font-size: var(--cathaya-fs-12);
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--cathaya-muted);
  }

  .row {
    display: flex;
    gap: 0.6rem;
    align-items: flex-start;
    padding: 0.55rem 0.6rem;
    border-radius: 6px;
    cursor: pointer;
  }

  .row:hover {
    background: var(--cathaya-hover);
  }

  /* 编辑器设置的分段控制行：左说明，右分段按钮（和主题三格同一套语言） */
  .seg-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 1rem;
    padding: 0.55rem 0.6rem;
    border-radius: 6px;
  }

  .seg-row:hover {
    background: var(--cathaya-hover);
  }

  .seg {
    display: flex;
    background: var(--cathaya-hover);
    border-radius: 7px;
    padding: 2px;
    gap: 2px;
    flex-shrink: 0;
  }

  .seg-cell {
    padding: 0.15rem 0.6rem;
    background: none;
    border: none;
    border-radius: 5px;
    font: inherit;
    font-size: var(--cathaya-fs-13);
    color: var(--cathaya-muted);
    cursor: pointer;
    transition:
      background-color var(--cathaya-motion-fast) ease,
      color var(--cathaya-motion-fast) ease;
  }

  .seg-cell:hover {
    color: var(--cathaya-fg);
  }

  .seg-cell.active {
    background: var(--cathaya-surface);
    color: var(--cathaya-accent);
    box-shadow: 0 1px 2px rgba(0, 0, 0, 0.12);
  }

  .row input {
    margin-top: 0.15rem;
    flex-shrink: 0;
    cursor: pointer;
  }

  .row-text {
    display: flex;
    flex-direction: column;
    gap: 0.15rem;
    min-width: 0;
  }

  .row-label {
    font-size: var(--cathaya-fs-13);
    color: var(--cathaya-fg);
  }

  .row-desc {
    font-size: var(--cathaya-fs-13);
    color: var(--cathaya-muted);
    line-height: 1.45;
  }

  .row-off {
    font-size: var(--cathaya-fs-12);
    color: var(--cathaya-muted);
    opacity: 0.8;
    line-height: 1.45;
  }

  /* 默认存储位置那一行：左边说明，右边按钮 */
  .path-row {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 0.8rem;
    padding: 0.55rem 0.6rem;
  }

  .row-path {
    margin-top: 0.2rem;
    font-family: "SF Mono", Menlo, monospace;
    font-size: var(--cathaya-fs-12);
    color: var(--cathaya-fg);
    word-break: break-all;
  }

  .row-path.unset {
    font-family: inherit;
    color: var(--cathaya-muted);
    font-style: italic;
  }

  .path-actions {
    flex-shrink: 0;
    display: flex;
    gap: 0.35rem;
  }

  .settings-foot {
    flex-shrink: 0;
    display: flex;
    align-items: center;
    gap: 0.8rem;
    padding: 0.6rem 1rem;
    border-top: 1px solid var(--cathaya-border);
  }

  .reset-btn {
    padding: 0.25rem 0.7rem;
    background: transparent;
    border: 1px solid var(--cathaya-border);
    border-radius: 4px;
    font: inherit;
    font-size: var(--cathaya-fs-13);
    color: var(--cathaya-fg);
    cursor: pointer;
    transition: background-color var(--cathaya-motion-fast) ease;
  }

  .reset-btn:hover {
    background: var(--cathaya-hover);
  }

  .foot-note {
    font-size: var(--cathaya-fs-12);
    color: var(--cathaya-muted);
  }
</style>
