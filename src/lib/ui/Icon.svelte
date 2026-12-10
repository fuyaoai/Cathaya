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
    | "folder-open"
    | "folder-closed"
    | "document"
    | "dots"
    | "chevron-down"
    | "chevron-right"
    | "plus"
    | "xmark"
    | "tree"
    | "warning"
    | "pencil"
    | "link"
    | "sun"
    | "moon"
    | "monitor"
    | "sidebar"
    | "file-plus"
    | "graph";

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
    <!-- 真正的 8 齿齿轮（fill 风格，evenodd 挖中心孔）。
         之前用"圆 + 8 条放射线"画齿轮，用户反馈看着像太阳——换成
         极坐标生成的闭合齿形路径，一眼就能认出是设置齿轮。 -->
    <path
      fill="currentColor"
      stroke="none"
      fill-rule="evenodd"
      d="M14.30 8.00 L12.07 9.68 L12.45 12.45 L9.68 12.07 L8.00 14.30 L6.32 12.07 L3.55 12.45 L3.93 9.68 L1.70 8.00 L3.93 6.32 L3.55 3.55 L6.32 3.93 L8.00 1.70 L9.68 3.93 L12.45 3.55 L12.07 6.32 Z M8 5.6a2.4 2.4 0 1 0 0 4.8 2.4 2.4 0 0 0 0-4.8z"
    />
  {:else if name === "folder"}
    <path
      d="M1.8 3.8h4.1l1.7 2h6.6a1.2 1.2 0 0 1 1.2 1.2v5.6a1.2 1.2 0 0 1-1.2 1.2H3a1.2 1.2 0 0 1-1.2-1.2V3.8z"
    />
  {:else if name === "folder-closed"}
    <!-- 圆润版：大圆角闭合轮廓。与 folder-open 组成「同一枚图标的两态」，
         取代原来"箭头 + 通用文件夹"的组合（作者 2026-12-08 要求：
         不用折叠箭头，直接用图标本身表达开合）。 -->
    <path
      d="M2 5.5A2.5 2.5 0 0 1 4.5 3h2.2c.5 0 .97.2 1.33.54l.74.72c.35.34.83.54 1.32.54h1.41A2.5 2.5 0 0 1 14 7.3v4.2A2.5 2.5 0 0 1 11.5 14h-7A2.5 2.5 0 0 1 2 11.5z"
    />
  {:else if name === "folder-open"}
    <!-- 开盖态：背板 + 向前掀开的前片，透视比闭合态轻一点 -->
    <path
      d="M2 11.5V5.5A2.5 2.5 0 0 1 4.5 3h2.2c.5 0 .97.2 1.33.54l.74.72c.35.34.83.54 1.32.54h1.41A2.5 2.5 0 0 1 14 7.3v.5"
    />
    <path
      d="M2.05 12.3 4.1 7.6c.19-.45.63-.74 1.12-.74h8.63c.6 0 1.02.58.86 1.15l-1.6 5.2c-.14.45-.55.75-1.02.75H3.2c-.75 0-1.29-.72-1.15-1.46z"
    />
  {:else if name === "document"}
    <path
      d="M4 1.6h5.2L12.6 5v9.2a1.2 1.2 0 0 1-1.2 1.2H4a1.2 1.2 0 0 1-1.2-1.2V2.8A1.2 1.2 0 0 1 4 1.6z"
    />
    <path d="M9.2 1.6V5h3.4" />
  {:else if name === "dots"}
    <!-- ⋯ 更多操作。之前各处用文本「⋯」，字体会影响渲染、竖向对齐也难控制，
         换成 SVG 填充圆点和全套图标保持一致 -->
    <g fill="currentColor" stroke="none">
      <circle cx="3" cy="8" r="1.2" />
      <circle cx="8" cy="8" r="1.2" />
      <circle cx="13" cy="8" r="1.2" />
    </g>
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
  {:else if name === "graph"}
    <!-- 知识图谱：三个节点连成三角，最朴素的「关系」表示 -->
    <circle cx="8" cy="3.5" r="1.9" />
    <circle cx="3.6" cy="12" r="1.9" />
    <circle cx="12.4" cy="12" r="1.9" />
    <path d="M6.9 5.2 4.6 10.2" />
    <path d="M9.1 5.2 11.4 10.2" />
    <path d="M5.4 12h5.2" />
  {:else if name === "link"}
    <!-- 链环（feather link 缩放到 16 网格）——符号链接的 🔗 标记 -->
    <g transform="translate(-4 -4)">
      <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
      <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
    </g>
  {:else if name === "sun"}
    <!-- 亮色模式。注意和 gear 的区别：gear 是 fill 齿形，这里是空心圆 + 8 条
         放射线——之前正是这个画法被误认成太阳，所以现在它真的就是太阳。 -->
    <circle cx="8" cy="8" r="3.1" />
    <path
      d="M8 1.4v1.6M8 13v1.6M1.4 8h1.6M13 8h1.6M3.4 3.4l1.15 1.15M11.45 11.45l1.15 1.15M12.6 3.4l-1.15 1.15M4.55 11.45L3.4 12.6"
    />
  {:else if name === "moon"}
    <!-- 暗色模式：月牙（一个圆被另一个圆咬掉一口的轮廓） -->
    <path d="M13.2 9.9A5.9 5.9 0 0 1 6.1 2.8a5.9 5.9 0 1 0 7.1 7.1z" />
  {:else if name === "monitor"}
    <!-- 跟随系统：显示器 -->
    <rect x="1.6" y="2.6" width="12.8" height="8.4" rx="1.2" />
    <path d="M5.6 14h4.8M8 11v3" />
  {:else if name === "sidebar"}
    <!-- 折叠/展开侧边栏：一个方框，左侧竖线分出侧栏区 -->
    <rect x="1.6" y="2.6" width="12.8" height="10.8" rx="1.6" />
    <path d="M6.2 2.6v10.8" />
  {:else if name === "file-plus"}
    <!-- 新建文件：文档 + 加号 -->
    <path d="M4 1.6h5.2L12.6 5v9.2a1.2 1.2 0 0 1-1.2 1.2H4a1.2 1.2 0 0 1-1.2-1.2V2.8A1.2 1.2 0 0 1 4 1.6z" />
    <path d="M9.2 1.6V5h3.4" />
    <path d="M7.7 8v4.2M5.6 10.1h4.2" />
  {/if}
</svg>
