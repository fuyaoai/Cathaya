// 打印辅助：从完整导出 HTML 里拆出 <style> 和 <body> 内容。
//
// 放独立 .ts 而不是 .svelte：Svelte 编译器会把 <script> 里的
// <style>/</style> 字面量误当成模板标签（e/element_unclosed），
// .ts 文件没有这个问题。

/** 正则里用 <[s]tyle> 这种写法避免出现裸标签字面量 */
export function splitExportHtml(html: string): {
  style: string;
  bodyContent: string;
} {
  const styleMatch = html.match(/<[s]tyle>([\s\S]*?)<\/[s]tyle>/);
  const bodyMatch = html.match(/<[b]ody[^>]*>([\s\S]*?)<\/[b]ody>/);
  return {
    style: styleMatch?.[1] ?? "",
    bodyContent: bodyMatch?.[1] ?? html,
  };
}
