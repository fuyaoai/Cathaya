// Cathaya 编辑器扩展清单
//
// 抽成单独模块的原因：测试和编辑器必须用**同一份**配置，否则测试通过了
// 也不代表真实编辑器没问题（schema 一旦不一致，markdown 往返就会丢内容）。
//
// 注意：StarterKit 3 已内置 link / strike / underline / listKeymap，
// 不要再单独引入，否则 Tiptap 会报 Duplicate extension names。

import type { Extensions } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import Placeholder from "@tiptap/extension-placeholder";
import Typography from "@tiptap/extension-typography";
import TaskList from "@tiptap/extension-task-list";
import TaskItem from "@tiptap/extension-task-item";
import Image from "@tiptap/extension-image";
import Highlight from "@tiptap/extension-highlight";
import Subscript from "@tiptap/extension-subscript";
import Superscript from "@tiptap/extension-superscript";
import {
  Table,
  TableRow,
  TableHeader,
  TableCell,
} from "@tiptap/extension-table";
import CodeBlockLowlight from "@tiptap/extension-code-block-lowlight";
import { common, createLowlight } from "lowlight";

import { MarkdownExtension } from "./markdown";
import { decodeImageSrc, toImageUrl } from "./imageAssets";
import { SearchHighlight } from "./searchHighlight";
import { WikiLinkDecoration } from "./wikiLinkDecoration";
import { CodeCopy } from "./codeCopy";

/**
 * 图片节点：attrs.src 存原文（相对路径），渲染时才解析成 asset:// URL。
 * 见 imageAssets.ts —— 存原文是为了保存时不把运行时 URL 写进用户文件。
 */
function createImageNode(docPath: () => string | null) {
  return Image.extend({
    addStorage() {
      return {
        markdown: {
          // 图片是**块级**节点：prosemirror-markdown 默认的 image 序列化器
          // 不调 closeBlock，紧跟的段落会被写到同一行（`![](a.png)正文`）——
          // 下次解析图就变成段落里的内联图了。补上 closeBlock 才和原文一致。
          serialize(state: any, node: any) {
            const src = String(node.attrs.src ?? "").replace(/[()]/g, "\\$&");
            const alt = state.esc(node.attrs.alt ?? "");
            const title = node.attrs.title
              ? ` "${String(node.attrs.title).replace(/"/g, '\\"')}"`
              : "";
            state.write(`![${alt}](${src}${title})`);
            state.closeBlock(node);
          },
        },
      };
    },
    addAttributes() {
      return {
        ...this.parent?.(),
        src: {
          default: null,
          parseHTML: (el: HTMLElement) => decodeImageSrc(el.getAttribute("src") ?? ""),
          renderHTML: (attrs: Record<string, unknown>) => ({
            src: toImageUrl(String(attrs.src ?? ""), docPath()),
          }),
        },
      };
    },
  });
}

export function createExtensions(
  opts: { largeDoc?: boolean; docPath?: () => string | null } = {},
): Extensions {
  const { largeDoc = false } = opts;
  const docPath = opts.docPath ?? (() => null);
  return [
    MarkdownExtension,
    // 页面内搜索（⌘F）的高亮。纯 Decoration，不进文档也不进历史，
    // 所以大文档模式也保留——它只在有关键词时才干活。
    SearchHighlight,
    // 双链高亮：纯 Decoration，不改文档结构（大文档也保留，只在有 [[ ]] 时干活）
    WikiLinkDecoration,
    // 代码块复制按钮：纯 Decoration.widget，不进文档也不进 .md
    CodeCopy,
    StarterKit.configure({
      // 大文档模式：启用 StarterKit 自带的普通 CodeBlock（无高亮），
      // 否则禁用（用下面带语法高亮的 CodeBlockLowlight）
      codeBlock: largeDoc ? {} : false,
      link: { openOnClick: false, autolink: true },
    }),
    Placeholder.configure({ placeholder: "在这里开始写作…" }),
    // 大文档（PRD §8.1）：关掉 Typography 智能排版，只保留基础渲染
    ...(largeDoc ? [] : [Typography]),
    TaskList,
    TaskItem.configure({ nested: true }),
    createImageNode(docPath),
    Highlight,
    Subscript,
    Superscript,
    Table.configure({ resizable: true }),
    TableRow,
    TableHeader,
    TableCell,
    // lowlight 高亮是大文档的主要开销，降级模式直接不带
    ...(largeDoc
      ? []
      : [CodeBlockLowlight.configure({ lowlight: createLowlight(common) })]),
  ];
}
