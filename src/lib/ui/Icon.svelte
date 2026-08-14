<!--
  Icon.svelte — 统一线性 SVG 图标（16x16 网格，stroke 风格，currentColor）。

  为什么不用 emoji：macOS 上 emoji 渲染成彩色，跟「克制、原生感」的设计语言
  （PRD §7.1）冲突；SVG 单色线性图标更接近 SF Symbols 的观感，自动跟随
  主题色和 hover 态（color 继承 currentColor）。
-->
<script lang="ts">
  type IconName =
    | "search"
    | "gear"
    | "folder"
    | "document"
    | "chevron-down"
    | "chevron-right"
    | "plus"
    | "xmark"
    | "tree"
    | "warning"
    | "pencil";

  let {
    name,
    size = 16,
    class: cls = "",
  }: { name: IconName; size?: number; class?: string } = $props();
</script>

<svg
  width={size}
  height={size}
  viewBox="0 0 16 16"
  fill="none"
  stroke="currentColor"
  stroke-width="1.3"
  stroke-linecap="round"
  stroke-linejoin="round"
  class={cls}
  aria-hidden="true"
>
  {#if name === "search"}
    <circle cx="7" cy="7" r="4.5" />
    <path d="m10.5 10.5 3.5 3.5" />
  {:else if name === "gear"}
    <circle cx="8" cy="8" r="2.6" />
    <path
      d="M8 1.6v1.8M8 12.6v1.8M1.6 8h1.8M12.6 8h1.8M3.5 3.5l1.3 1.3M11.2 11.2l1.3 1.3M12.5 3.5l-1.3 1.3M4.8 11.2l-1.3 1.3"
    />
  {:else if name === "folder"}
    <path
      d="M1.8 3.8h4.1l1.7 2h6.6a1.2 1.2 0 0 1 1.2 1.2v5.6a1.2 1.2 0 0 1-1.2 1.2H3a1.2 1.2 0 0 1-1.2-1.2V3.8z"
    />
  {:else if name === "document"}
    <path
      d="M4 1.6h5.2L12.6 5v9.2a1.2 1.2 0 0 1-1.2 1.2H4a1.2 1.2 0 0 1-1.2-1.2V2.8A1.2 1.2 0 0 1 4 1.6z"
    />
    <path d="M9.2 1.6V5h3.4" />
  {:else if name === "chevron-down"}
    <path d="m4 6 4 4 4-4" />
  {:else if name === "chevron-right"}
    <path d="m6 4 4 4-4 4" />
  {:else if name === "plus"}
    <path d="M8 3.2v9.6M3.2 8h9.6" />
  {:else if name === "xmark"}
    <path d="m4 4 8 8M12 4l-8 8" />
  {:else if name === "tree"}
    <path d="M8 1.8 10.8 5.6H9.4l2.6 3.6H9.9l2.5 3.8H3.6l2.5-3.8H4L6.6 5.6H5.2z" />
    <path d="M8 13v1.4" />
  {:else if name === "warning"}
    <path d="M8 2.2 14.6 13.4a.8.8 0 0 1-.7 1.2H2.1a.8.8 0 0 1-.7-1.2z" />
    <path d="M8 6.2v3.4" />
    <path d="M8 11.6v.2" />
  {:else if name === "pencil"}
    <path
      d="M10.9 2.1a1.1 1.1 0 0 1 1.6 0l1.4 1.4a1.1 1.1 0 0 1 0 1.6L5.7 13.3l-3 .8.8-3z"
    />
  {/if}
</svg>
