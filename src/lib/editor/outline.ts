// 文档大纲：从 markdown 源码里提取 H1–H3 标题，并给出它们在编辑器里的位置。
//
// 为什么按行扫正则、不拿 markdown-it 建 token 树：面板只要「标题 + 行号」，
// 一次全量解析对大文档是白花的开销（这个模块会在每次 300ms 防抖序列化后重跑）。
// 按行扫一遍只有「围栏 / 标题」两种状态，O(n) 且零依赖。
//
// 与 CommonMark 的差异（刻意的取舍，见文件末尾 shortcut 注释）：setext 标题
// （`标题` 下一行 `===`）识别不了，4 空格缩进代码块里的 `#` 会误报。
// 两者在 Cathaya 的正文里极少出现，误报的代价是一行多余的大纲项，不是数据损坏。

import type { Node as PMNode } from "@tiptap/pm/model";

export interface OutlineEntry {
  level: 1 | 2 | 3;
  /** 已经去掉行内 markdown 记号的纯文字，直接显示 */
  text: string;
  /** 1-based 源码行号 */
  line: number;
}

/** 围栏开始：最多 3 个空格缩进 + 三格以上反引号或波浪号 */
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
/** ATX 标题：`#` 后必须有空白（所以 `#tag` 不是标题），最多 3 个空格缩进 */
const HEADING = /^ {0,3}(#{1,6})[ \t]+(.*)$/;

/** 行内记号净化：面板显示纯文字，不要 `**`、`` ` ``、`[文字](链接)` 这些源码记号 */
function inlineText(raw: string): string {
  return raw
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*`~]/g, "")
    .trim();
}

export function extractOutline(markdown: string): OutlineEntry[] {
  const out: OutlineEntry[] = [];
  let fence: { char: string; len: number } | null = null;

  markdown.split("\n").forEach((raw, i) => {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    const fenceMatch = FENCE.exec(line);

    if (fence) {
      // 结束围栏：同一种字符、长度不小于开始、后面只能有空白（``` 里可以有 ``` ` 之类）
      if (
        fenceMatch &&
        fenceMatch[1][0] === fence.char &&
        fenceMatch[1].length >= fence.len &&
        line.slice(fenceMatch[0].length).trim() === ""
      ) {
        fence = null;
      }
      return;
    }
    if (fenceMatch) {
      fence = { char: fenceMatch[1][0], len: fenceMatch[1].length };
      return;
    }

    const m = HEADING.exec(line);
    if (!m) return;
    const level = m[1].length;
    if (level > 3) return; // 只要 H1–H3
    // ATX 闭合：`## 标题 ##` → `标题`（CommonMark 要求闭合串前有空白）
    const text = inlineText(m[2].replace(/[ \t]+#+[ \t]*$/, ""));
    // `## ##` 这种「只有闭合串」的标题是空标题，不进面板
    if (!text || /^#+$/.test(text)) return;
    out.push({ level: level as OutlineEntry["level"], text, line: i + 1 });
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
 *
 * 为什么不用源码行号直接换算：ProseMirror 的位置是文档坐标，和源码行号没有
 * 稳定的换算关系（一个段落可能跨多行，标题里还可能有行内节点）。所以让
 * 两边都按「第 n 个标题」对齐，只有在源码比文档旧（防抖窗口内）时才退回
 * level + text 匹配。
 */
export function headingJumpPositions(doc: PMNode): HeadingPosition[] {
  const out: HeadingPosition[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name !== "heading") return;
    const level = node.attrs.level as number;
    if (level > 3) return;
    out.push({ level, text: node.textContent, pos });
  });
  return out;
}