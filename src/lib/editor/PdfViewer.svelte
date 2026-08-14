<!--
  PdfViewer.svelte — 内嵌 PDF 查看（只读）

  - iframe 加载 asset:// 协议的本地 PDF：macOS WKWebView 自带 PDF 查看器
    （翻页、缩放、搜索都是系统原生 UI），零依赖
  - 只读：不读进 Markdown 编辑器、不写回
  - 跟随 currentFile.revision：外部修改时 {#key} 强制重建 iframe 重新加载
-->
<script lang="ts">
  import { convertFileSrc } from "@tauri-apps/api/core";
  import { currentFile } from "../stores/cathaya.svelte";

  let url = $derived(
    currentFile.path ? convertFileSrc(currentFile.path) : "",
  );
</script>

{#if url}
  <!-- {#key}：文件被外部替换时重新加载 -->
  {#key currentFile.revision}
    <iframe class="pdf-frame" src={url} title="PDF 预览"></iframe>
  {/key}
{/if}

<style>
  .pdf-frame {
    width: 100%;
    height: 100%;
    border: none;
    background: #808080; /* 系统 PDF 查看器的灰色底 */
    display: block;
  }
</style>
