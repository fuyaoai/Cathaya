// 只读 HTML 渲染的辅助函数（纯函数，可单测）
//
// 为什么需要它：HtmlViewer 用 iframe srcdoc 渲染本地 .html 文件，
// srcdoc 没有文件系统路径概念——HTML 里 `<img src="images/a.png">`
// 这种**相对路径**在 srcdoc 里解析不到。这里把相对路径图片重写成
// asset:// 协议（Tauri 的本地文件协议，CSP 的 img-src 已放行 asset:）。

import { convertFileSrc } from "@tauri-apps/api/core";

/** 把相对路径解析成绝对路径（处理 ./ 和 ../，不依赖浏览器 URL 解析） */
export function resolveRelativePath(baseDir: string, rel: string): string {
  const parts = [...baseDir.split("/").filter(Boolean), ...rel.split("/")];
  const out: string[] = [];
  for (const p of parts) {
    if (p === "" || p === ".") continue;
    if (p === "..") {
      out.pop();
      continue;
    }
    out.push(p);
  }
  return "/" + out.join("/");
}

/**
 * 重写 HTML 里相对路径的 <img src> 为 asset:// 绝对地址。
 * 不动的：外链（http/https）、内联（data:）、已是 asset:、绝对路径（/ 开头）。
 *
 * @param toUrl 路径 → URL 的转换函数，默认用 Tauri 的 convertFileSrc
 * （测试时传 mock，避免依赖 Tauri 运行时）
 */
export function rewriteHtmlAssets(
  html: string,
  htmlPath: string,
  toUrl: (path: string) => string = convertFileSrc,
): string {
  const dir = htmlPath.includes("/")
    ? htmlPath.substring(0, htmlPath.lastIndexOf("/") + 1)
    : "";
  return html.replace(/<img\b([^>]*)\bsrc\s*=\s*["']([^"']+)["']/gi, (full, attrs, src) => {
    if (/^(https?:|data:|asset:|\/)/i.test(src)) return full;
    const abs = resolveRelativePath(dir, src);
    // attrs 是 src 之前的其他属性（含可能的前导空格），拼回去时清掉尾部空白
    return `<img${attrs.trimEnd()} src="${toUrl(abs)}"`;
  });
}
