// 文档内「默认标题行」的解析逻辑（纯函数，可单测）。
//
// 规则（2026-11-02 作者拍板）：
//   - 正文**不以 H1 开头**时，内容区第一行显示默认标题（回退顺序：
//     front matter 的 title 字段 → 文件名去扩展名）
//   - 正文自带 `# 标题` → 不显示默认标题行（避免标题重复）
//   - front matter / 前导空行会被跳过后再判断首行是否 H1

/**
 * @param content 文档 Markdown 原文
 * @param fallback 默认标题（文件名去扩展名）
 * @returns 标题行文本；返回 null 表示正文自带 H1，不显示默认标题行
 */
export function resolveDocTitle(content: string, fallback: string): string | null {
  let text = content;
  let fmTitle: string | null = null;

  // front matter：先剥离（标题判断只看正文首行），顺手取 title 字段
  const fm = text.match(/^---\r?\n[\s\S]*?\r?\n---[ \t]*\r?\n?/);
  if (fm) {
    text = text.slice(fm[0].length);
    const m = fm[0].match(/^title:[ \t]*(.+)$/m);
    if (m) {
      const v = m[1].trim().replace(/^["']|["']$/g, "");
      if (v) fmTitle = v;
    }
  }

  // 第一个非空行是否为 H1（恰好一个 # + 空格；`##` 是 H2 不算，`#无空格` 不是标题）
  const lines = text.split(/\r?\n/);
  let i = 0;
  while (i < lines.length && lines[i].trim() === "") i += 1;
  if (/^#[ \t]+\S/.test(lines[i] ?? "")) return null;

  return fmTitle ?? fallback;
}

/** 文件路径 → 去扩展名的文件名（"v1.2 笔记.md" → "v1.2 笔记"，只去最后一个扩展名） */
export function stripExtension(fileName: string): string {
  return fileName.replace(/\.[^./]+$/, "");
}

/**
 * 由「旧路径 + 新标题（不含扩展名）」拼出重命名后的完整路径。
 * 保留原扩展名；新标题为空或含 / : 时返回 null（调用方当作取消/拒绝）。
 */
export function composeRenamePath(path: string, newStem: string): string | null {
  const stem = newStem.trim();
  if (!stem || /[/:]/.test(stem)) return null;
  const slash = path.lastIndexOf("/");
  const base = slash >= 0 ? path.slice(slash + 1) : path;
  if (!base) return null;
  const dot = base.lastIndexOf(".");
  const ext = dot > 0 ? base.slice(dot) : "";
  const parent = slash >= 0 ? path.slice(0, slash) : "";
  return parent ? `${parent}/${stem}${ext}` : `${stem}${ext}`;
}
