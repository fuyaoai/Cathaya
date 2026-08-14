<!--
  PrintView.svelte — 把导出的排版内容交给系统打印面板（「存为 PDF」）

  为什么不用 iframe 打印：WKWebView **不支持子框架打印**（tauri#13451），
  iframe.contentWindow.print() 被静默忽略——之前导出点了没反应就是这个。

  做法：把导出 HTML 的模板 CSS 注入主文档 head、body 内容渲染进一个
  打印宿主容器，然后调**主窗口** window.print()（wry 支持 macOS 打印）。
  @media print 时隐藏 Cathaya 界面、只显示打印宿主。
-->
<script lang="ts">
  import { onMount } from "svelte";
  import { splitExportHtml } from "./printUtil";

  let { html, onDone }: { html: string; onDone: () => void } = $props();

  onMount(() => {
    // 从完整导出 HTML 里拆出模板 CSS 和 body 内容
    const { style, bodyContent } = splitExportHtml(html);

    // 模板 CSS 注入主文档（body 级规则直接作用于主 body，继承给打印宿主）
    const styleEl = document.createElement("style");
    styleEl.id = "cathaya-print-style";
    styleEl.textContent = style;
    document.head.appendChild(styleEl);

    const host = document.getElementById("cathaya-print-host");
    if (host) host.innerHTML = bodyContent;

    // 等渲染稳定后打印（同步阻塞到打印面板关闭）
    setTimeout(() => {
      window.print();
      // 清理，避免影响下次导出/页面
      styleEl.remove();
      if (host) host.innerHTML = "";
      onDone();
    }, 250);
  });
</script>

<!-- 打印宿主：平时隐藏，@media print 时显示（见下方全局规则） -->
<div id="cathaya-print-host" class="print-host" aria-hidden="true"></div>

<style>
  :global(.print-host) {
    display: none;
  }

  /* 打印时：隐藏 Cathaya 全部界面（#app 的直接子元素），只显示导出内容 */
  @media print {
    :global(#app > :not(.print-host)) {
      display: none !important;
    }
    :global(.print-host) {
      display: block !important;
    }
  }
</style>
