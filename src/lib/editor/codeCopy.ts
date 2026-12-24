// 代码块右上角的「复制」按钮（ProseMirror Decoration.widget）。
// 用 Decoration 而不是 NodeView / 手插 DOM：按钮不进文档、不进历史、不会被序列化
// 进 .md，DOM 仍归 ProseMirror 管。点击处理在这个插件自己的 handleClick 里。

import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { Node as PMNode } from "@tiptap/pm/model";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { showToast } from "../stores/toast.svelte";

function makeButton(): HTMLElement {
  const el = document.createElement("button");
  Object.assign(el, {
    type: "button",
    className: "code-copy-btn",
    contentEditable: "false",
    textContent: "复制",
    title: "复制代码",
  });
  return el;
}

function build(doc: PMNode): DecorationSet {
  const decos: Decoration[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name !== "codeBlock") return;
    // pos + 1 = 代码块内容起点；side: -1 挂在最前面，不改 node 文本
    decos.push(Decoration.widget(pos + 1, makeButton, { side: -1, ignoreSelection: true }));
    return false;
  });
  return DecorationSet.create(doc, decos);
}

const codeCopyKey = new PluginKey<DecorationSet>("codeCopy");

export const CodeCopy = Extension.create({
  name: "codeCopy",
  addProseMirrorPlugins() {
    return [
      new Plugin<DecorationSet>({
        key: codeCopyKey,
        state: {
          init: (_, { doc }) => build(doc),
          apply: (tr, old) => (tr.docChanged ? build(tr.doc) : old),
        },
        props: {
          decorations: (s) => codeCopyKey.getState(s) ?? DecorationSet.empty,
          handleClick(_view, _pos, event) {
            return handleCodeCopyClick(event);
          },
        },
      }),
    ];
  },
});

/** 点中复制按钮就拦下事件并复制；返回 true 表示已处理 */
export function handleCodeCopyClick(event: Event): boolean {
  const btn = (event.target as HTMLElement | null)?.closest?.(
    ".code-copy-btn",
  ) as HTMLElement | null;
  if (!btn) return false;
  event.preventDefault();
  void copyCodeBlock(btn).catch((err) => showToast(`复制失败：${err}`));
  return true;
}

/** 点击复制：读代码文本（排除按钮自身），成功后 1.5s 内显示「已复制」 */
export async function copyCodeBlock(btn: HTMLElement): Promise<void> {
  const code = btn.closest("pre")?.querySelector("code");
  if (!code) return;
  const clone = code.cloneNode(true) as HTMLElement;
  clone.querySelectorAll(".code-copy-btn").forEach((n) => n.remove());
  await writeText(clone.textContent ?? "");
  btn.textContent = "已复制";
  btn.classList.add("copied");
  setTimeout(() => {
    btn.textContent = "复制";
    btn.classList.remove("copied");
  }, 1500);
}
