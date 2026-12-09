// 超长段落检测与自动分段。
//
// 背景（2026-12-09 实测）：
//   同样 5.5 万字，分成 91 段的文档打字 19ms，而整篇一个段落的文档打字 79ms
//   （峰值 187ms）。DOM 节点数不是瓶颈（单段落只有 9 个节点），
//   瓶颈是浏览器要给一个 5.5 万字符的文本节点做换行计算——
//   每敲一个字就重排整段。
//
// 关闭代码高亮对这个场景毫无作用（那种文档里通常没有代码块）。
// 真正有效的只有一条：让文档重新有段落边界。
//
// 所以这里提供一个**用户主动触发**的分段：不偷偷改文件，
// 由大文档提示条上的按钮调用。切分点只选句末标点，不动句子内部。

import type { Editor } from "@tiptap/core";
import { editorToMarkdown } from "./markdown";

/** 单段落超过这个长度就认为「太长」——浏览器排版开始肉眼可见地变慢 */
export const MAX_PARA_CHARS = 3000;

/** 文档里最长的那一段有多少字（用 markdown 原文算，不必进编辑器） */
export function longestParagraphChars(markdown: string): number {
  let max = 0;
  for (const block of markdown.split(/\n{2,}/)) {
    if (block.length > max) max = block.length;
  }
  return max;
}

/**
 * 把超长段落按句末标点切开。
 *
 * @returns 新增的段落数（0 表示没有可切的东西）
 */
export function autoSplitLongParagraphs(editor: Editor): number {
  const markdown = editorToMarkdown(editor);
  let added = 0;

  const blocks = markdown.split(/\n{2,}/).map((block) => {
    if (block.length <= MAX_PARA_CHARS) return block;
    // 标题、引用、列表项有语义前缀，切开就破坏了结构——跳过
    if (/^\s*([#>\-*+]|\d+[.)])\s/.test(block)) return block;

    // 只在句末标点后切：句号、问号、叹号、分号（含全角）
    const sentences = block.split(/(?<=[。！？；.!?;])/);
    const parts: string[] = [];
    let cur = "";
    for (const s of sentences) {
      cur += s;
      if (cur.length >= MAX_PARA_CHARS) {
        if (cur.trim()) parts.push(cur.trim());
        cur = "";
      }
    }
    if (cur.trim()) parts.push(cur.trim());
    if (parts.length <= 1) return block;

    added += parts.length - 1;
    return parts.join("\n\n");
  });

  if (added === 0) return 0;
  // emitUpdate: true —— 这是一次真正的文档修改，要走正常的置脏/自动保存链路
  editor.commands.setContent(blocks.join("\n\n"), { emitUpdate: true });
  return added;
}
