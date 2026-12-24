// 源码模式（PRD §3.1.2 L103）：wysiwyg ⇄ source 两态切换的纯逻辑。
//
// 只做两态，分屏 split 留给后续卡。这里抽成纯函数是为了能脱离 Svelte
// 组件和 store 直接测（切换方向、哪些文件能进源码态），免得这些判断
// 散落在 tabs / App 里没法单测。

export type ViewMode = "wysiwyg" | "source";

/**
 * 切一下视图。缺省（undefined，即从未切过）当作 wysiwyg → 切到 source。
 */
export function nextView(view: ViewMode | undefined): ViewMode {
  return view === "source" ? "wysiwyg" : "source";
}

/**
 * 这个文件能不能进源码模式。
 *
 * HTML / PDF 走的是只读渲染器（HtmlViewer / PdfViewer），没有「源码」这一说，
 * 按 ⌘/ 不该有任何反应。草稿（path 为 null）走的是 Markdown 编辑器，能切。
 */
export function canUseSourceMode(path: string | null): boolean {
  if (!path) return true;
  return !/\.(html?|htm|pdf)$/i.test(path);
}