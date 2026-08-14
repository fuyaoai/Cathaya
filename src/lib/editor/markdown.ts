// Cathaya markdown 双向转换
//
// 为什么不用 prosemirror-markdown 的 defaultMarkdownParser/Serializer：
// 那两个是绑定在 prosemirror-markdown **自带的基础 schema** 上的，跟 Tiptap 的
// schema 不是同一套。跨 schema 塞节点会被静默丢弃（实测：解析出 size=11 的文档，
// 塞进 Tiptap 后变成 size=2 的空段落，再序列化回来是空字符串）——这会在自动保存时
// 把用户的原文件覆写成空的。
//
// 正确做法是用绑定到 **当前编辑器 schema** 的解析/序列化器。tiptap-markdown
// (MIT) 就是干这个的：它按 Tiptap 已装的扩展动态构建 markdown-it 解析器和
// MarkdownSerializer，并且对没有 markdown 语法的节点/标记（下划线、高亮、上下标）
// 走 HTML 兜底，保证往返无损。

import type { Editor } from "@tiptap/core";
import { Markdown } from "tiptap-markdown";
import type { MarkdownStorage } from "tiptap-markdown";

// tiptap-markdown 没有声明它往 editor.storage 上挂了什么，这里补上类型
declare module "@tiptap/core" {
  interface Storage {
    markdown: MarkdownStorage;
  }
}

/**
 * 必须加进 Editor 的 extensions 里，否则下面两个函数拿不到解析/序列化器
 */
export const MarkdownExtension = Markdown.configure({
  html: true, // 下划线/高亮/上下标没有 markdown 语法，靠 HTML 兜底才不丢
  tightLists: true,
  bulletListMarker: "-",
  linkify: false, // 不自动把裸 URL 变成链接，避免改动用户原文
  breaks: false, // 单个换行不当 <br>，遵循 CommonMark
  transformPastedText: true, // 粘贴 markdown 文本时按 markdown 解析
  transformCopiedText: true, // 复制出去是 markdown 而不是纯文本
});

function storage(editor: Editor): MarkdownStorage {
  const s = editor.storage.markdown as MarkdownStorage | undefined;
  if (!s) {
    throw new Error(
      "Cathaya: 编辑器没有装 MarkdownExtension，无法做 markdown 转换",
    );
  }
  return s;
}

/**
 * Tiptap doc → markdown 字符串
 */
export function editorToMarkdown(editor: Editor): string {
  return storage(editor).getMarkdown();
}

/**
 * markdown 字符串 → Tiptap doc
 * emitUpdate: false —— 程序化载入不算用户编辑，不能触发自动保存
 * cursor: "start" 把光标放到文档开头（默认行为是保持当前位置，
 * 导致打开新文件时滚动位置继承自上一个文件）
 */
export function markdownToEditor(
  editor: Editor,
  markdown: string,
  opts: { cursor?: "start" | "end" } = {},
): void {
  editor.commands.setContent(markdown, { emitUpdate: false });
  if (opts.cursor === "start") {
    editor.commands.setTextSelection(0);
  } else if (opts.cursor === "end") {
    editor.commands.setTextSelection(editor.state.doc.content.size);
  }
}
