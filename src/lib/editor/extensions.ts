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

export function createExtensions(): Extensions {
  return [
    MarkdownExtension,
    StarterKit.configure({
      codeBlock: false, // 用下面带语法高亮的版本
      link: { openOnClick: false, autolink: true },
    }),
    Placeholder.configure({ placeholder: "在这里开始写作…" }),
    Typography,
    TaskList,
    TaskItem.configure({ nested: true }),
    Image,
    Highlight,
    Subscript,
    Superscript,
    Table.configure({ resizable: true }),
    TableRow,
    TableHeader,
    TableCell,
    CodeBlockLowlight.configure({ lowlight: createLowlight(common) }),
  ];
}
