<script lang="ts">
  import { onMount, onDestroy } from "svelte";

  // 错误状态
  let mountError = $state<string | null>(null);
  let warnings: string[] = $state([]);

  onMount(() => {
    // 1) 抓未捕获错误 → 显示在屏
    const onError = (e: ErrorEvent) => {
      mountError = e.message + "\n\n" + (e.error?.stack || "");
    };
    const onReject = (e: PromiseRejectionEvent) => {
      mountError = "Promise 错误: " + String(e.reason);
    };
    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onReject);

    // 2) 抓 Svelte 编译错误（vite 推过来）
    const origConsoleError = console.error;
    console.error = (...args: unknown[]) => {
      const text = args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ");
      if (text.includes("is not exported") || text.includes("Cannot read") || text.includes("$state")) {
        mountError = text;
      }
      warnings = [...warnings.slice(-10), text];
      origConsoleError.apply(console, args);
    };

    return () => {
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onReject);
    };
  });

  function copy() {
    navigator.clipboard.writeText(mountError || warnings.join("\n") || "无错误");
  }
</script>

{#if mountError}
  <div
    style="position: fixed; inset: 0; background: #1a1a1a; color: #ff6b6b; padding: 40px; font-family: monospace; font-size: var(--cathaya-fs-15); overflow: auto; z-index: 99999;"
  >
    <h1 style="color: #ff6b6b; margin-bottom: 20px;">❌ Cathaya 加载错误</h1>
    <pre style="white-space: pre-wrap;">{mountError}</pre>
    <button
      onclick={copy}
      style="margin-top: 20px; padding: 8px 16px; background: #ff6b6b; color: #1a1a1a; border: none; cursor: pointer;"
    >
      复制错误
    </button>
  </div>
{/if}
