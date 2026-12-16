// Markdown 正文里的图片本地路径解析（纯函数，可单测）
//
// 为什么需要它：文档里写的图片几乎都是**相对路径**
// （`![](图/1214-TP4/output/01-cover.png)`，相对当前 .md 所在目录）。
// 但 WebView 的 origin 是 app 自己（打包后 tauri://localhost，dev 是
// 127.0.0.1:1420），相对路径会解析到 app 根目录下 → 永远加载不到，
// 只显示一个碎图。HTML 阅读器早就做了同样的事（见 htmlRewriter.ts），
// Markdown 这边漏了。
//
// 两条纪律：
// 1. 节点 attr 里存**原文**：markdown-it 会把中文 percent-encode
//    （图/ → %E5%9B%BE/），解析时 decode 回去。这样「读进来再写回去」
//    跟原文件一致，也不会把 asset:// 这种运行时 URL 写进用户文档。
// 2. 只在 renderHTML 那一刻把本地路径换成 asset:// URL。

import { convertFileSrc } from "@tauri-apps/api/core";
import { resolveRelativePath } from "./htmlRewriter";

/** 外链 / 内联 / 已经是协议的，都不用本地解析 */
const EXTERNAL = /^(?:https?:|data:|blob:|asset:|mailto:|#|\/\/)/i;
const FILE_URL = /^file:\/\//i;

export function isLocalImageSrc(src: string): boolean {
  return !!src && !EXTERNAL.test(src);
}

/** markdown-it 的 normalizeLink 会把非 ASCII 编码掉，还原成原文 */
export function decodeImageSrc(src: string): string {
  if (!src.includes("%")) return src;
  try {
    return decodeURIComponent(src);
  } catch {
    return src; // 本来就有裸 % 的路径（如 100%.png）解码会抛，原样返回
  }
}

/** 取目录（带尾斜杠）；没有斜杠时退回空串（相对当前目录） */
export function dirOf(filePath: string): string {
  return filePath.includes("/") ? filePath.slice(0, filePath.lastIndexOf("/") + 1) : "";
}

/**
 * 图片 src → 可在 webview 里加载的 URL。
 *
 * @param docPath 当前文档的绝对路径；草稿（还没落盘）传 null，原样返回
 * @param toUrl 路径 → URL 的转换，默认 Tauri 的 convertFileSrc（测试注入 mock）
 */
export function toImageUrl(
  src: string,
  docPath: string | null,
  toUrl: (path: string) => string = convertFileSrc,
): string {
  if (!isLocalImageSrc(src) || !docPath) return src;
  const decoded = decodeImageSrc(src);
  if (FILE_URL.test(decoded)) {
    return toUrl(decoded.replace(FILE_URL, ""));
  }
  // / 开头当绝对文件路径（本地阅读器里没有「网站根目录」这回事）
  const abs = decoded.startsWith("/") ? decoded : resolveRelativePath(dirOf(docPath), decoded);
  return toUrl(abs);
}
