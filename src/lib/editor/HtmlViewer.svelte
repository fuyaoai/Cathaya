<!--
  HtmlViewer.svelte — 只读渲染 .html / .htm 文件（方案 B）
  
  - 读文件内容 → iframe srcdoc 渲染出网页效果（标题/列表/表格/图片）
  - sandbox（不带 allow-scripts）：本地 HTML 里的脚本**不执行**——网页里
    如果有恶意 JS 也伤害不到 Cathaya（也读不了本地文件）
  - 只读：不进入 Markdown 编辑器、不自动保存、不标记 dirty，**绝不碰文件**
  - 相对路径图片重写为 asset:// 协议（见 htmlRewriter.ts）
  - 跟随 currentFile.revision：外部修改会自动重载
-->
<script lang="ts">
  import { invoke } from "@tauri-apps/api/core";
  import { currentFile } from "../stores/cathaya.svelte";
  import { rewriteHtmlAssets } from "./htmlRewriter";

  let html = $state("");
  let error = $state<string | null>(null);
  let lastPath: string | null = null;
  let lastRevision = -1;

  // 跟随 currentFile：打开/切换标签/外部修改（revision++）都重新渲染
  $effect(() => {
    const path = currentFile.path;
    const revision = currentFile.revision;
    if (!path) return;
    if (path === lastPath && revision === lastRevision) return;
    lastPath = path;
    lastRevision = revision;
    void load(path);
  });

  async function load(path: string): Promise<void> {
    try {
      const result = await invoke<{ path: string; content: string }>("read_file", {
        path,
      });
      html = rewriteHtmlAssets(result.content, path);
      error = null;
    } catch (e) {
      error = String(e);
    }
  }
</script>

{#if error}
  <div class="html-error">
    <p>打开失败：{error}</p>
  </div>
{:else}
  <!-- srcdoc 渲染：内容来自本地文件；sandbox 禁脚本，只读安全 -->
  <iframe
    class="html-frame"
    sandbox=""
    srcdoc={html}
    title="HTML 预览（只读）"
  ></iframe>
{/if}

<style>
  .html-frame {
    width: 100%;
    height: 100%;
    border: none;
    background: #ffffff;
    display: block;
  }

  .html-error {
    padding: 3rem 1rem;
    text-align: center;
    color: var(--cathaya-muted);
    font-size: 0.9rem;
  }
</style>
