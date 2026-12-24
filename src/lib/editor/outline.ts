// 文档大纲：从 markdown 源码提取 H1–H3，并给出它们在编辑器文档里的位置。
// 按行扫 fence/ATX（O(n) 零依赖），不建 token 树——面板只要「标题 + 位置」，
// 每次防抖序列化后重跑，全量解析对大文档是白花的开销。
// shortcut: 识别不了 setext 标题、引用块内 `> #` 也不算（编辑器里算，会让两边
//           序列错位，跳转靠 level+文字 兜底）；触发条件 = 正文出现这两种写法
//           （Cathaya 正文极少），代价是面板少一项，不是数据损坏。

import type { Node as PMNode } from "@tiptap/pm/model";

export interface OutlineEntry {
  level: 1 | 2 | 3;
  /** 已去掉行内 markdown 记号的纯文字，直接显示 */
  text: string;
  /** 1-based 源码行号 */
  line: number;
}

/** 围栏开始：最多 3 空格缩进 + 三格以上反引号或波浪号 */
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
/** ATX 标题：# 后必须有空白（所以 #tag 不是标题），最多 3 空格缩进 */
const HEADING = /^ {0,3}(#{1,6})[ \t]+(.*)$/;

// 只剥「成对」的行内记号，留下字面 * ~ _（剥错会让显示文字和编辑器标题
// 对不上 → 点大纲静默不跳，见 OutlinePanel.jump）。链接正则吃一层括号，
// 覆盖 `[x](https://a/(b))`。
function inlineText(raw: string): string {
  return raw
    .replace(/!?\[([^\]]*)\]\((?:[^()\s]|\([^()]*\))*\)/g, "$1")
    .replace(/(\*\*|__)(.+?)\1/g, "$2")
    .replace(/(\*|_)(.+?)\1/g, "$2")
    .replace(/~~(.+?)~~/g, "$1")
    .replace(/`(.+?)`/g, "$1")
    .trim();
}

export function extractOutline(markdown: string): OutlineEntry[] {
  const out: OutlineEntry[] = [];
  let fence: { char: string; len: number } | null = null;
  markdown.split("\n").forEach((raw, i) => {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    const fenceMatch = FENCE.exec(line);
    if (fence) {
      // 结束围栏：同字符、不短于开始、后面只能有空白
      if (
        fenceMatch &&
        fenceMatch[1][0] === fence.char &&
        fenceMatch[1].length >= fence.len &&
        line.slice(fenceMatch[0].length).trim() === ""
      )
        fence = null;
      return;
    }
    if (fenceMatch) {
      fence = { char: fenceMatch[1][0], len: fenceMatch[1].length };
      return;
    }
    const m = HEADING.exec(line);
    if (!m || m[1].length > 3) return;
    // ATX 闭合：`## 标题 ##` → `标题`（闭合串前要有空白）
    const text = inlineText(m[2].replace(/[ \t]+#+[ \t]*$/, ""));
    if (!text || /^#+$/.test(text)) return; // 空标题不进面板
    out.push({ level: m[1].length as OutlineEntry["level"], text, line: i + 1 });
  });
  return out;
}

export interface HeadingPosition {
  level: number;
  text: string;
  /** 标题节点在 ProseMirror 文档里的位置，交给 view.nodeDOM() 取 DOM */
  pos: number;
}

/**
 * 编辑器文档里 H1–H3 标题的位置，顺序与 extractOutline 一致。
 * 位置是文档坐标，和源码行号没有稳定换算关系，所以两边按「第 n 个标题」对齐；
 * 只有源码比文档旧（防抖窗口内）或 setext 标题错位时，才退回 level+text 匹配。
 */
export function headingJumpPositions(doc: PMNode): HeadingPosition[] {
  const out: HeadingPosition[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name !== "heading") return;
    const level = node.attrs.level as number;
    if (level <= 3) out.push({ level, text: node.textContent, pos });
  });
  return out;
}