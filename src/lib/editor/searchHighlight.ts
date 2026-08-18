// 页面内搜索（⌘F）——在当前文档里查找 / 高亮 / 上下跳转。
//
// 和 ⌘P 快速打开、⌘⇧P 命令面板的区别：那两个搜的是**文件**（哪个文件叫什么），
// 这个搜的是**当前这一篇文档里的文字**。是两回事，所以是两套 UI。
//
// 为什么是 ProseMirror 插件而不是直接改 DOM：
//   编辑器的 DOM 由 ProseMirror 管着，手动往里插 <mark> 会让它的 view 和
//   document 状态不一致，下一次输入就可能把用户的字吃掉或者报错。
//   正确做法是 Decoration —— 它只是"渲染时额外加的样式"，不进文档、不进历史、
//   不会被保存进 .md 文件。
//
// 已知限制（有意接受）：
//   ProseMirror 的文本节点会被 mark 切开，所以「**粗**体」里横跨加粗边界的
//   词搜不到（比如文档里是 `**重**要`，搜「重要」不会命中）。
//   要修得引入跨节点的文本索引，代价远大于收益，暂不做。

import { Extension } from "@tiptap/core";
import type { Editor } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { Node as PMNode } from "@tiptap/pm/model";

export type Match = { from: number; to: number };

export type SearchState = {
  query: string;
  matches: Match[];
  /** 当前定位到第几个（0 起），没有命中时是 0 */
  index: number;
  deco: DecorationSet;
};

export const searchKey = new PluginKey<SearchState>("cathayaSearch");

/** 全文找出所有命中位置。大小写不敏感（普通用户的默认预期）。 */
function findMatches(doc: PMNode, query: string): Match[] {
  const matches: Match[] = [];
  if (!query) return matches;
  const needle = query.toLowerCase();

  doc.descendants((node, pos) => {
    if (!node.isText || !node.text) return;
    const hay = node.text.toLowerCase();
    let i = hay.indexOf(needle);
    while (i !== -1) {
      matches.push({ from: pos + i, to: pos + i + query.length });
      // 从命中末尾继续找（不重叠）；needle 至少 1 字符，这里不会死循环
      i = hay.indexOf(needle, i + needle.length);
    }
  });

  return matches;
}

function buildDeco(doc: PMNode, matches: Match[], index: number): DecorationSet {
  if (matches.length === 0) return DecorationSet.empty;
  return DecorationSet.create(
    doc,
    matches.map((m, i) =>
      Decoration.inline(m.from, m.to, {
        class: i === index ? "cathaya-find cathaya-find-current" : "cathaya-find",
      }),
    ),
  );
}

/** index 环绕：到最后一个再按"下一个"回到第一个 */
function wrap(index: number, len: number): number {
  if (len === 0) return 0;
  return ((index % len) + len) % len;
}

export const SearchHighlight = Extension.create({
  name: "cathayaSearchHighlight",

  addProseMirrorPlugins() {
    return [
      new Plugin<SearchState>({
        key: searchKey,
        state: {
          init: () => ({
            query: "",
            matches: [],
            index: 0,
            deco: DecorationSet.empty,
          }),
          apply(tr, prev, _oldState, newState) {
            const meta = tr.getMeta(searchKey) as
              | { query?: string; index?: number }
              | undefined;

            // 没有搜索相关的 meta，文档也没变 —— 原样返回，避免每次光标移动都重算
            if (!meta && !tr.docChanged) return prev;
            // 没在搜索时文档变化也不用管
            if (!meta && !prev.query) return prev;

            const query = meta?.query ?? prev.query;
            // 换了关键词、或者文档被改了，都必须重新找：
            // 文档改了之后旧的 from/to 会错位，高亮会飘到别的字上。
            const matches =
              meta?.query !== undefined || tr.docChanged
                ? findMatches(newState.doc, query)
                : prev.matches;

            // 换关键词时回到第一个命中
            const rawIndex =
              meta?.index ?? (meta?.query !== undefined ? 0 : prev.index);
            const index = wrap(rawIndex, matches.length);

            return {
              query,
              matches,
              index,
              deco: buildDeco(newState.doc, matches, index),
            };
          },
        },
        props: {
          decorations: (state) => searchKey.getState(state)?.deco ?? DecorationSet.empty,
        },
      }),
    ];
  },
});

// ===== 给 UI 用的操作函数 =====

export function getSearchState(editor: Editor): SearchState | null {
  return searchKey.getState(editor.state) ?? null;
}

/**
 * 换关键词。index 归零并滚到第一个命中。
 *
 * 注意用 setMeta 而不是普通的 transaction 内容改动：这条 tr 不改文档，
 * 所以不会触发 onUpdate → 不会把文件标记成"未保存"。搜索是只读操作。
 */
export function setSearchQuery(editor: Editor, query: string): void {
  const tr = editor.state.tr.setMeta(searchKey, { query, index: 0 });
  tr.setMeta("addToHistory", false); // 搜索不该能被 ⌘Z 撤销
  editor.view.dispatch(tr);
  scrollToCurrent(editor);
}

/** 上一个 / 下一个（delta = -1 / +1），到头自动环绕 */
export function stepSearch(editor: Editor, delta: number): void {
  const st = getSearchState(editor);
  if (!st || st.matches.length === 0) return;
  const tr = editor.state.tr.setMeta(searchKey, { index: st.index + delta });
  tr.setMeta("addToHistory", false);
  editor.view.dispatch(tr);
  scrollToCurrent(editor);
}

export function clearSearch(editor: Editor): void {
  const tr = editor.state.tr.setMeta(searchKey, { query: "", index: 0 });
  tr.setMeta("addToHistory", false);
  editor.view.dispatch(tr);
}

/**
 * 把当前命中滚进视野。
 *
 * 不用 tr.scrollIntoView() —— 那个是跟着**选区**滚的，而我们没有移动选区
 * （移动选区会把用户的光标从他正在写的地方抢走）。所以直接找到那段文字
 * 对应的 DOM 节点自己滚。
 */
function scrollToCurrent(editor: Editor): void {
  const st = getSearchState(editor);
  if (!st || st.matches.length === 0) return;
  const m = st.matches[st.index];
  try {
    const at = editor.view.domAtPos(m.from);
    const node = at.node;
    const el =
      node.nodeType === Node.ELEMENT_NODE
        ? (node as HTMLElement)
        : node.parentElement;
    el?.scrollIntoView({ block: "center", behavior: "smooth" });
  } catch {
    // 位置刚好在文档被改动的瞬间失效了，跳过这次滚动即可
  }
}
