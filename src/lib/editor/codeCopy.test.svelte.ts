// 代码块复制按钮回归测试。
// 钉住：按钮挂在 <pre> 里、不进序列化（不进 .md）、点按钮**经 ProseMirror someProp("handleClick") 接线**
// 被插件接住（删掉 CodeCopy 的 props.handleClick 这条必红）、复制内容不含按钮文字、点完显示「已复制」。

import { it, expect, vi, beforeEach } from "vitest";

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

beforeEach(() => {
  copied.length = 0;
});

it("代码块带复制按钮、不进 .md、经 someProp 接线复制并显示已复制", async () => {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const editor = new Editor({ element: el, extensions: createExtensions() });
  markdownToEditor(editor, "```js\nconst x = 1;\n```\n");

  const btn = el.querySelector("pre .code-copy-btn") as HTMLElement | null;
  expect(btn).not.toBeNull();
  expect(btn!.textContent).toBe("复制");
  expect(editorToMarkdown(editor)).toBe("```js\nconst x = 1;\n```");

  // 接线断言：走 view.someProp("handleClick")，和 ProseMirror 实际分发的路径一致。
  // jsdom 没有布局，posAtCoords 拿不到坐标，所以直接传事件对象模拟。
  // 不直调 handleCodeCopyClick——那样删了插件接线测试也照样绿。
  const view = editor.view;
  let prevented = false;
  const fakeEvent = {
    target: btn!,
    preventDefault() {
      prevented = true;
    },
  } as unknown as MouseEvent;
  let intercepted = false;
  view.someProp("handleClick", (handler) => {
    intercepted = handler(view, 1, fakeEvent) === true;
    return intercepted;
  });
  expect(intercepted).toBe(true);
  expect(prevented).toBe(true);

  await vi.waitFor(() => expect(btn!.textContent).toBe("已复制"));
  expect(copied).toEqual(["const x = 1;"]);
  expect(btn!.classList.contains("copied")).toBe(true);
  editor.destroy();
});

it("handleCodeCopyClick 点非按钮目标返回 false、不复制", () => {
  const div = document.createElement("div");
  document.body.appendChild(div);
  let handled = true;
  div.addEventListener("click", (e) => {
    handled = handleCodeCopyClick(e);
  });
  div.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  expect(handled).toBe(false);
  expect(copied).toEqual([]);
});
