<!--
  HtmlViewer.svelte — 只读渲染 .html / .htm 文件

  - 读文件内容 → iframe srcdoc 渲染出网页效果
  - 交互：设置里「允许 HTML 脚本」开（默认）→ iframe 带 allow-scripts，
    动态网页/可点击交互可用；关 → 完全禁脚本（纯静态，最安全）
  - 网络防护始终在：CSP connect-src 只放行本机 IPC，HTML 里的 JS
    发不出外网请求，也读不了本地文件（asset 读取被 CSP 挡）
  - 相对路径图片重写为 asset:// 协议（见 htmlRewriter.ts）
  - 跟随 currentFile.revision：外部修改会自动重载
-->
<script lang="ts">
  import { invoke } from "@tauri-apps/api/core";
  import { currentFile } from "../stores/cathaya.svelte";
  import { settings } from "../stores/settings.svelte";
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
  <!-- {#key}：sandbox 属性变化不会让已加载文档重新授权，设置切换时强制重建 -->
  {#key settings.allowHtmlScripts}
    <iframe
      class="html-frame"
      sandbox={settings.allowHtmlScripts ? "allow-scripts" : ""}
      srcdoc={html}
      title="HTML 预览"
    ></iframe>
  {/key}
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
    font-size: var(--cathaya-fs-15);
  }
</style>
