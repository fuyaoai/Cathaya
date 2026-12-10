// 把正文里的 `[[双链]]` 渲染成可点的高亮。
//
// 用 ProseMirror 的 **Decoration** 而不是自定义 Mark / Node：
//
//   · Decoration 只影响「怎么画」，不碰文档结构。
//     所以 [[笔记]] 在文档里始终是 8 个普通字符，序列化回 Markdown
//     一个字节都不变——用 Obsidian 打开还是原样的双链。
//   · 换成 Mark 的话就得处理 input rule、粘贴、序列化、往返转换，
//     任何一处漏了都会在保存时改写用户的文件。
//
// 代价：链接不可编辑（光标进去还是普通文本）——但这正是想要的，
// 双链是导航用的，不是一种新的富文本。

import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { Node as PMNode } from "@tiptap/pm/model";
import { resolveWikiTarget } from "../wiki/wikiStore.svelte";

const WIKI_RE = /\[\[([^\[\]|\n]+?)(?:\|([^\[\]\n]+?))?\]\]/g;

function build(doc: PMNode): DecorationSet {
  const decos: Decoration[] = [];

  doc.descendants((node, pos) => {
    if (!node.isText || !node.text) return;
    // 代码块里的 [[...]] 是例子不是链接，跳过（和 Rust 侧规则一致）
    const parent = doc.resolve(pos).parent;
    if (parent.type.name === "codeBlock") return;
    if (node.marks.some((m) => m.type.name === "code")) return;

    WIKI_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = WIKI_RE.exec(node.text))) {
      const target = m[1].split("#")[0].trim();
      if (!target) continue;
      const exists = resolveWikiTarget(target) !== null;
      decos.push(
        Decoration.inline(pos + m.index, pos + m.index + m[0].length, {
          class: exists ? "wiki-link" : "wiki-link wiki-link-broken",
          "data-wiki-target": target,
          title: exists ? `打开「${target}」` : `「${target}」还不存在，点击创建`,
        }),
      );
    }
  });

  return DecorationSet.create(doc, decos);
}

const wikiKey = new PluginKey<DecorationSet>("wikiLinkDecoration");

export const WikiLinkDecoration = Extension.create({
  name: "wikiLinkDecoration",

  addProseMirrorPlugins() {
    return [
      new Plugin<DecorationSet>({
        key: wikiKey,
        state: {
          init: (_, { doc }) => build(doc),
          // 文档变了才重建；选区和滚动变化不重算
          apply: (tr, old) => (tr.docChanged ? build(tr.doc) : old),
        },
        props: {
          decorations(state) {
            return wikiKey.getState(state);
          },
        },
      }),
    ];
  },
});
