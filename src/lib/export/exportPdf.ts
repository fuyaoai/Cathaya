// 导出 PDF：md → 套模板 HTML → 打印（window.print → 系统「存为 PDF」）
//
// 技术路径：markdown-it 渲染 md → 相对图片重写 asset:// → 套模板（CSS +
// front matter 骨架）→ 打印。不引入 PDF 引擎——webview 自带的排版/打印
// 能力就是引擎（复用系统能力才叫轻）。

import MarkdownIt from "markdown-it";
import { convertFileSrc } from "@tauri-apps/api/core";
import { templates, parseFrontMatter } from "./templates";
import { rewriteHtmlAssets } from "../editor/htmlRewriter";

const md = new MarkdownIt({
  html: true, // 允许 md 里的 HTML
  linkify: false,
  breaks: false,
});

/**
 * 构建导出 HTML。filePath 用于解析相对路径图片。
 * @param toUrl 图片路径→URL 转换（默认 Tauri convertFileSrc；测试注入 mock）
 */
export function buildExportHtml(
  markdown: string,
  filePath: string,
  templateId: string,
  toUrl: (path: string) => string = convertFileSrc,
): string {
  const tpl = templates.find((t) => t.id === templateId) ?? templates[0];
  const { meta, body } = parseFrontMatter(markdown);
  const contentHtml = md.render(body);
  const withAssets = rewriteHtmlAssets(contentHtml, filePath, toUrl);
  const skeleton = tpl.build ? tpl.build(meta) : { header: "", footer: "" };

  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<style>${tpl.css}</style>
</head>
<body class="tpl-${tpl.id}">
${skeleton.header ?? ""}
<main class="doc-body">${withAssets}</main>
${skeleton.footer ?? ""}
</body>
</html>`;
}
