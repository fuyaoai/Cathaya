// 代码块复制按钮回归测试。
// 钉住：按钮挂在 <pre> 里、不进序列化（不进 .md）、点按钮复制内容不含按钮文字、
// 点完按钮显示「已复制」。

import { it, expect, vi } from "vitest";

const copied: string[] = [];
vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({
  writeText: (t: string) => {
    copied.push(t);
    return Promise.resolve();
  },
}));

import { Editor } from "@tiptap/core";
import { createExtensions } from "./extensions";
import { editorToMarkdown, markdownToEditor } from "./markdown";
import { handleCodeCopyClick } from "./codeCopy";

it("代码块带复制按钮、不进 .md、点击复制并显示已复制", async () => {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const editor = new Editor({ element: el, extensions: createExtensions() });
  markdownToEditor(editor, "```js\nconst x = 1;\n```\n");

  const btn = el.querySelector("pre .code-copy-btn") as HTMLElement | null;
  expect(btn).not.toBeNull();
  expect(btn!.textContent).toBe("复制");
  expect(editorToMarkdown(editor)).toBe("```js\nconst x = 1;\n```");

  let handled = false;
  btn!.addEventListener("click", (e) => {
    handled = handleCodeCopyClick(e);
  });
  btn!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  expect(handled).toBe(true);
  await vi.waitFor(() => expect(btn!.textContent).toBe("已复制"));
  expect(copied).toEqual(["const x = 1;"]);
  expect(btn!.classList.contains("copied")).toBe(true);
  editor.destroy();
});
