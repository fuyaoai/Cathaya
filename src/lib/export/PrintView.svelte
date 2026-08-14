<!--
  PrintView.svelte — 把导出的 HTML 交给系统打印面板（用户选「存为 PDF」）
  
  - 隐藏 iframe 加载导出 HTML（blob URL，与父页面同源），加载完调
    contentWindow.print() → macOS 系统打印面板（含「存为 PDF」）
  - 打印完回调 onDone 清理
-->
<script lang="ts">
  import { onMount } from "svelte";

  let { html, onDone }: { html: string; onDone: () => void } = $props();
  let frame: HTMLIFrameElement | null = null;

  onMount(() => {
    const url = URL.createObjectURL(new Blob([html], { type: "text/html" }));
    if (frame) {
      frame.src = url;
      frame.addEventListener("load", () => {
        // 等渲染稳定一点再弹打印面板
        setTimeout(() => {
          frame?.contentWindow?.print();
          URL.revokeObjectURL(url);
          onDone();
        }, 250);
      });
    }
  });
</script>

<!-- 移到屏幕外：必须真实渲染才能打印，display:none 会跳过 -->
<iframe
  bind:this={frame}
  title="导出打印预览"
  style="position: fixed; left: -10000px; top: 0; width: 800px; height: 1100px; border: none;"
></iframe>
